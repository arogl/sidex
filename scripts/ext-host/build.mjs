import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
import { build } from 'esbuild';
const VSCODE_TAG = fs.readFileSync(`${ROOT}/.vscode-version`, 'utf8').trim();
const C = `${ROOT}/.cache/vscode-sync/${VSCODE_TAG}/packages`;
const out = process.argv[2] ?? `${ROOT}/apps/desktop/extension-host/real-host.cjs`;
const entry = process.argv[3] ?? `${C}/workbench/src/api/node/extensionHostProcess.ts`;
if (!fs.existsSync(entry)) {
	console.error(
		`VS Code ${VSCODE_TAG} sources are not in .cache/vscode-sync yet (missing ${entry}).\nFetch them once with:\n  bun packages/build/src/vscode-sync/cli.ts prepare ${VSCODE_TAG}`
	);
	process.exit(1);
}
// With SIDEX_TRACE_PROCESSES=1 the host logs every child process an extension starts (spawn, fork,
// execFile, exec) with its pid, exit and errors, to stderr. Used to find out why a language server
// that an extension should launch never appears. Off unless the variable is set.
const PROCESS_TRACE = `if (process.env.SIDEX_TRACE_PROCESSES) {
  const __cp = require('child_process');
  const __short = (v) => { try { return JSON.stringify(v).slice(0, 400); } catch { return String(v); } };
  for (const __k of ['spawn', 'fork', 'execFile', 'exec']) {
    const __orig = __cp[__k];
    __cp[__k] = function (...a) {
      let c;
      try { c = __orig.apply(this, a); } catch (e) { console.error('[sidex-trace] ' + __k + ' threw: ' + e.message + ' args=' + __short(a.slice(0, 2))); throw e; }
      console.error('[sidex-trace] ' + __k + ' pid=' + (c && c.pid) + ' args=' + __short(a.slice(0, 2)));
      if (c && c.on) {
        c.on('error', (e) => console.error('[sidex-trace] ' + __k + ' pid=' + c.pid + ' error: ' + e.message));
        c.on('exit', (code, sig) => console.error('[sidex-trace] ' + __k + ' pid=' + c.pid + ' exit code=' + code + ' signal=' + sig));
      }
      return c;
    };
  }
}`;
// With SIDEX_TRACE_RPC=1 the host logs every request it sends to the main thread that has had no reply
// for 10 seconds (and again every 30 seconds while it stays pending), as "[sidex-rpc] no reply after Ns:
// MainThreadX.method". Used to find which main-thread call an extension is stuck waiting on. The code is
// spliced into VS Code's rpcProtocol.ts as it is bundled, so the synced sources stay untouched.
const RPC_TRACE_HELPER = `
const __sidexTraceRpc = !!(globalThis.process && globalThis.process.env && globalThis.process.env.SIDEX_TRACE_RPC);
const __sidexPending = new Map();
let __sidexTimer;
function __sidexTraceStart(callId, name) {
	__sidexPending.set(callId, { name, since: Date.now(), lastLogged: 0 });
	if (!__sidexTimer) {
		__sidexTimer = setInterval(() => {
			const now = Date.now();
			for (const e of __sidexPending.values()) {
				if (now - e.since >= 10000 && now - e.lastLogged >= 30000) {
					e.lastLogged = now;
					console.error('[sidex-rpc] no reply after ' + Math.round((now - e.since) / 1000) + 's: ' + e.name);
				}
			}
		}, 5000);
		if (__sidexTimer.unref) { __sidexTimer.unref(); }
	}
}
`;
const sidexRpcTrace = {
  name: 'sidex-rpc-trace',
  setup(b) {
    b.onLoad({ filter: /[\\/]services[\\/]extensions[\\/]common[\\/]rpcProtocol\.ts$/ }, (a) => {
      let src = fs.readFileSync(a.path, 'utf8');
      const classMarker = 'export class RPCProtocol extends Disposable implements IRPCProtocol {';
      const callMarker = 'this._pendingRPCReplies[callId] = new PendingRPCReply(result, disposable);';
      if (!src.includes(classMarker) || !src.includes(callMarker)) {
        console.error('[ext-host build] rpcProtocol.ts changed; SIDEX_TRACE_RPC is not available');
        return null;
      }
      src = src.replace(classMarker, RPC_TRACE_HELPER + classMarker);
      src = src.replace(
        callMarker,
        callMarker +
          '\n\t\tif (__sidexTraceRpc) { __sidexTraceStart(callId, getStringIdentifierForProxy(rpcId) + "." + methodName);' +
          ' const __done = () => __sidexPending.delete(callId); result.then(__done, __done); }'
      );
      return { contents: src, loader: 'ts' };
    });
  },
};
const res = await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: out,
  logLevel: 'error',
  metafile: true,
  plugins: [sidexRpcTrace, {
    name: 'sidex-layers',
    setup(b) {
      b.onResolve({ filter: /^@sidex\// }, (a) => {
        const m = a.path.match(/^@sidex\/(base|platform|editor|workbench)\/(.*)$/);
        if (!m) return null;
        let rel = m[2].replace(/\.js$/, '');
        const cands = [
          `${C}/${m[1]}/src/${rel}.ts`, `${C}/${m[1]}/src/${rel}.js`,
          `${ROOT}/packages/${m[1]}/src/${rel}.ts`, `${ROOT}/packages/${m[1]}/src/${rel}.js`,
        ];
        const hit = cands.find((c) => fs.existsSync(c));
        return { path: hit ?? cands[0] };
      });
    },
  }],
  nodePaths: [`${ROOT}/node_modules`],
  alias: { minimist: `${ROOT}/scripts/ext-host/shims/minimist.js`, 'vscode-regexpp': `${ROOT}/scripts/ext-host/shims/vscode-regexpp.js`, '@vscode/proxy-agent': `${ROOT}/scripts/ext-host/shims/proxy-agent.js` },
  external: ['https-proxy-agent', 'http-proxy-agent', '@vscode/windows-process-tree', '@vscode/ripgrep-universal', 'electron', 'fsevents', '@vscode/native-watchdog', '@vscode/spdlog', '@parcel/watcher', 'node-pty', 'native-keymap', '@vscode/windows-registry', 'kerberos', '@vscode/sqlite3'],
  define: { 'import.meta.url': '__importMetaUrl' },
  banner: { js: "const __importMetaUrl = require('url').pathToFileURL(__filename).href;\n" + PROCESS_TRACE },
  tsconfigRaw: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } },
  loader: { '.json': 'json' },
}).catch((e) => { console.error(String(e.message).slice(0, 4000)); process.exit(1); });
const inputPaths = Object.keys(res.metafile.inputs);
const inputs = inputPaths.length;
console.log('bundled', inputs, 'modules ->', out);

// Where each module came from. The layer resolver above prefers the synced VS Code sources in .cache over
// SideX's own packages/, so a module that exists in both runs as upstream's copy, not SideX's. Reporting the
// split keeps "ported" from being mistaken for "running". Set SIDEX_EXT_HOST_REPORT=<file> to write the list
// of modules taken from the cache, and SIDEX_EXT_HOST_STRICT=1 to fail the build when there are any.
const fromCache = inputPaths.filter((p) => p.replaceAll('\\', '/').includes('.cache/vscode-sync/'));
const fromPackages = inputPaths.filter((p) => p.replaceAll('\\', '/').startsWith('packages/'));
const shadowed = fromCache.filter((p) => {
  const rel = p.replaceAll('\\', '/').split('/packages/')[1];
  return rel !== undefined && fs.existsSync(`${ROOT}/packages/${rel}`);
});
console.log(
  `sources: ${fromCache.length} from .cache/vscode-sync (${shadowed.length} of them also exist in packages/ and are ` +
    `shadowed by the cache copy), ${fromPackages.length} from packages/, ${inputs - fromCache.length - fromPackages.length} other`
);
if (process.env.SIDEX_EXT_HOST_REPORT) {
  const lines = fromCache.map((p) => {
    const rel = p.replaceAll('\\', '/').split('/packages/')[1];
    return `${shadowed.includes(p) ? 'shadows-packages' : 'cache-only'}\t${rel}`;
  });
  fs.writeFileSync(process.env.SIDEX_EXT_HOST_REPORT, lines.sort().join('\n') + '\n');
  console.log('wrote the list of cache modules to', process.env.SIDEX_EXT_HOST_REPORT);
}
if (process.env.SIDEX_EXT_HOST_STRICT === '1' && fromCache.length > 0) {
  console.error(`SIDEX_EXT_HOST_STRICT: ${fromCache.length} module(s) came from .cache/vscode-sync, not packages/`);
  process.exit(1);
}
