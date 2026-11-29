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
const res = await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: out,
  logLevel: 'error',
  metafile: true,
  plugins: [{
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
const inputs = Object.keys(res.metafile.inputs).length;
console.log('bundled', inputs, 'modules ->', out);
