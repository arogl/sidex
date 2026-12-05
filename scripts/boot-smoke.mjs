#!/usr/bin/env node
/**
 * Headless boot smoke test.
 *
 * `scripts/smoke-test.ts` checks static routes. This one loads the Vite dev
 * server in headless Chromium with a mocked Tauri bridge and checks that the
 * workbench actually starts and a few core views open. It catches the breakages
 * that pass tsc, Biome and the unit tests: a missing CSS or module import, a
 * constructor that throws at startup, a view that fails to render.
 *
 * It does NOT prove the real app works: the Rust backend, WebView2 and real
 * extensions are not involved. Treat a pass as "the frontend boots".
 *
 * Usage (needs Playwright's Chromium; run `bun run setup` first):
 *   node scripts/boot-smoke.mjs                 start Vite, run the checks
 *   node scripts/boot-smoke.mjs --port 14320    dev server port
 *   node scripts/boot-smoke.mjs --out <dir>     write a screenshot per step
 *   node scripts/boot-smoke.mjs --boot-timeout 300   seconds to wait for the workbench (default 180)
 *   node scripts/boot-smoke.mjs --url <url>     use a server that is already running
 *   node scripts/boot-smoke.mjs --chromium <p>  Chromium executable (or set CHROMIUM_PATH)
 * PLAYWRIGHT_MODULE=<path> loads Playwright from somewhere other than node_modules.
 *
 * Console errors are matched against the allowlist in scripts/boot-smoke.allow;
 * an unlisted console error fails the run.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(opt('--port', '14320'));
const outDir = opt('--out', '');
const chromiumPath = opt('--chromium', process.env.CHROMIUM_PATH || '');
const externalUrl = opt('--url', '');
const BOOT_TIMEOUT_MS = Number(opt('--boot-timeout', '180')) * 1000; // a cold Vite transform can be slow, especially on Windows

// Playwright is not a repo dependency. Look for it in node_modules, then in ~/.cache/sidex-playwright
// (`npm install --prefix ~/.cache/sidex-playwright playwright`, which keeps it out of the Bun workspace).
let chromium;
const playwrightCandidates = [
	process.env.PLAYWRIGHT_MODULE,
	'playwright',
	join(homedir(), '.cache', 'sidex-playwright', 'node_modules', 'playwright')
].filter(Boolean);
for (const candidate of playwrightCandidates) {
	try {
		({ chromium } = createRequire(import.meta.url)(candidate));
		break;
	} catch {
		// try the next location
	}
}
if (!chromium) {
	console.error(
		'boot-smoke: the "playwright" package was not found (`playwright install` only downloads browsers).\n' +
			'  Run: bun run smoke:setup\n' +
			'or set PLAYWRIGHT_MODULE to an existing install.'
	);
	process.exit(2);
}

function loadAllowlist() {
	const file = join(root, 'scripts', 'boot-smoke.allow');
	if (!existsSync(file)) {
		return [];
	}
	return readFileSync(file, 'utf-8')
		.split('\n')
		.map(l => l.trim())
		.filter(l => l && !l.startsWith('#'))
		.map(l => new RegExp(l));
}

/**
 * Answers for the Tauri commands the workbench calls while starting. Anything not listed gets null.
 * Do not add profiles_*, settings_get, remote_active_connections or take_pending_open_paths:
 * empty-array/object answers there make startup spin until Node runs out of memory.
 */
const MOCK_RESULTS = {
	get_user_data_dir: '/mock/sidex-user',
	get_os_info: { platform: 'linux', arch: 'x86_64', hostname: 'mock', homedir: '/mock/home', tmpdir: '/tmp' },
	get_default_shell: '/bin/bash',
	get_available_shells: [],
	get_all_env: {},
	mcp_list_servers: [],
	mcp_list_tools: []
};

for (const c of opt('--mock-skip', '').split(',').filter(Boolean)) {
	delete MOCK_RESULTS[c];
}

async function startVite() {
	const vite = spawn(
		'node',
		[
			'--max-old-space-size=8192',
			'node_modules/vite/bin/vite.js',
			'--config',
			'apps/workbench/vite.config.ts',
			'--port',
			String(port),
			'--host',
			'127.0.0.1', // Vite binds "localhost" by default, which can be ::1 only (Windows), so the 127.0.0.1 probe below never connected
			'--strictPort'
		],
		{ cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }
	);
	let log = '';
	vite.stdout.on('data', d => (log += d));
	vite.stderr.on('data', d => (log += d));
	for (let i = 0; i < 240; i++) {
		if (vite.exitCode !== null) {
			throw new Error(`Vite exited early:\n${log}`);
		}
		try {
			if ((await fetch(`http://127.0.0.1:${port}/`)).ok) {
				return { vite, log: () => log };
			}
		} catch {
			// not listening yet
		}
		await new Promise(r => setTimeout(r, 500));
	}
	vite.kill();
	throw new Error(`Vite did not start in time:\n${log.slice(-1500)}`);
}

const results = [];
const record = (name, ok, detail = '') => {
	results.push({ name, ok, detail });
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

async function main() {
	const allow = loadAllowlist();
	const server = externalUrl ? null : await startVite();
	const base = externalUrl || `http://127.0.0.1:${port}`;
	if (outDir) {
		mkdirSync(outDir, { recursive: true });
	}

	const browser = await chromium.launch(chromiumPath ? { executablePath: chromiumPath } : {});
	// The mocked get_os_info says linux, so look like Linux whatever the host is. Without this a Windows
	// host makes the workbench build backslash paths that the in-memory file system does not know, and
	// startup stalls.
	const userAgent = opt(
		'--user-agent',
		'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
	);
	const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, userAgent });
	const pageErrors = [];
	const consoleErrors = [];
	const httpErrors = [];
	const invokes = new Map();

	page.on('pageerror', e => pageErrors.push(String(e).slice(0, 400)));
	page.on('console', m => {
		if (m.type() === 'error') {
			// A system Chromium asks for /favicon.ico (Playwright's headless shell does not); the dev server has none.
			if (m.location().url.endsWith('/favicon.ico')) {
				return;
			}
			consoleErrors.push(m.text().replace(/%c/g, '').slice(0, 400));
		}
	});
	page.on('response', r => {
		if (r.status() >= 400) {
			httpErrors.push(`${r.status()} ${r.url().slice(0, 160)}`);
		}
	});
	await page.exposeFunction('__smokeInvoke', (cmd, a) => {
		invokes.set(cmd, (invokes.get(cmd) ?? 0) + 1);
		if (args.includes('--trace-invokes') && invokes.get(cmd) <= 3) {
			console.log(`invoke ${cmd} ${JSON.stringify(a ?? null).slice(0, 160)}`);
		}
	});
	await page.addInitScript(results => {
		let nextId = 1;
		// A small in-memory file system for the fs commands. Directories are a Set of
		// paths, files a Map of path to byte array. Missing paths reject with the same
		// text the Rust backend produces, which the provider maps to "file not found".
		const dirs = new Set(['/', '/mock', '/mock/sidex-user', '/mock/home']);
		const files = new Map();
		const parent = p => p.replace(/\/[^/]*$/, '') || '/';
		const missing = p => new Error(`No such file or directory (os error 2): ${p}`);
		const now = Math.floor(Date.now() / 1000);
		const statOf = (p, isDir, size) => ({
			size,
			is_dir: isDir,
			is_file: !isDir,
			is_symlink: false,
			modified: now,
			created: now,
			readonly: false
		});
		const fs = {
			stat: ({ path }) => {
				if (dirs.has(path)) {
					return statOf(path, true, 0);
				}
				if (files.has(path)) {
					return statOf(path, false, files.get(path).length);
				}
				throw missing(path);
			},
			read_file_bytes: ({ path }) => {
				if (!files.has(path)) {
					throw missing(path);
				}
				return files.get(path);
			},
			write_file_bytes: ({ path, content }) => {
				if (!dirs.has(parent(path))) {
					throw missing(parent(path));
				}
				files.set(path, content);
				return null;
			},
			mkdir: ({ path }) => {
				for (let d = path; d !== '/'; d = parent(d)) {
					dirs.add(d);
				}
				return null;
			},
			read_dir: ({ path }) => {
				if (!dirs.has(path)) {
					throw missing(path);
				}
				const prefix = path === '/' ? '/' : `${path}/`;
				const child = p => p.startsWith(prefix) && !p.slice(prefix.length).includes('/') && p !== path;
				return [
					...[...dirs]
						.filter(child)
						.map(p => ({
							name: p.slice(prefix.length),
							path: p,
							is_dir: true,
							is_file: false,
							is_symlink: false,
							size: 0,
							modified: now
						})),
					...[...files.keys()]
						.filter(child)
						.map(p => ({
							name: p.slice(prefix.length),
							path: p,
							is_dir: false,
							is_file: true,
							is_symlink: false,
							size: files.get(p).length,
							modified: now
						}))
				];
			},
			remove: ({ path }) => {
				files.delete(path);
				dirs.delete(path);
				return null;
			},
			rename: ({ oldPath, newPath }) => {
				if (files.has(oldPath)) {
					files.set(newPath, files.get(oldPath));
					files.delete(oldPath);
				}
				return null;
			},
			watch_start: () => nextId++,
			watch_stop: () => null
		};
		window.__TAURI_INTERNALS__ = {
			metadata: {
				currentWindow: { label: 'main' },
				currentWebview: { label: 'main', windowLabel: 'main' },
				windows: [{ label: 'main' }],
				webviews: [{ label: 'main', windowLabel: 'main' }]
			},
			transformCallback: f => {
				const id = nextId++;
				window[`_${id}`] = f;
				return id;
			},
			unregisterCallback: () => {},
			convertFileSrc: p => p,
			invoke: async (cmd, a) => {
				window.__smokeInvoke(cmd, a);
				if (cmd.startsWith('plugin:event|')) {
					return nextId++;
				}
				if (Object.hasOwn(fs, cmd)) {
					return fs[cmd](a ?? {});
				}
				return Object.hasOwn(results, cmd) ? results[cmd] : null;
			}
		};
	}, MOCK_RESULTS);

	const shot = async name => {
		if (outDir) {
			await page.screenshot({ path: join(outDir, `${name}.png`) });
		}
	};

	await page.goto(`${base}/`, { waitUntil: 'load' });

	// 1. the workbench starts
	let booted = false;
	const bootStart = Date.now();
	let requests = 0;
	page.on('request', () => requests++);
	const heartbeat = setInterval(() => {
		console.log(
			`  ...waiting for the workbench: ${Math.round((Date.now() - bootStart) / 1000)}s, ${requests} requests, ${invokes.size} Tauri commands called`
		);
	}, 15_000);
	try {
		await page.waitForSelector('.monaco-workbench', { timeout: BOOT_TIMEOUT_MS });
		booted = true;
	} catch {
		// reported below
	} finally {
		clearInterval(heartbeat);
	}
	if (!booted) {
		console.log(`  workbench did not appear after ${BOOT_TIMEOUT_MS / 1000}s (raise it with --boot-timeout <seconds>)`);
		console.log(`  page errors: ${JSON.stringify(pageErrors.slice(0, 5))}`);
		console.log(`  console errors: ${JSON.stringify([...new Set(consoleErrors)].slice(0, 8))}`);
		console.log(`  HTTP errors: ${JSON.stringify(httpErrors.slice(0, 5))}`);
		console.log(`  Tauri commands called: ${JSON.stringify([...invokes.keys()])}`);
		await shot('boot-failed');
	}
	record('workbench boots (.monaco-workbench)', booted);
	const overlay = await page.$('vite-error-overlay').catch(() => null);
	record(
		'no Vite error overlay',
		!overlay,
		overlay
			? (await page.evaluate(() => document.querySelector('vite-error-overlay')?.shadowRoot?.textContent ?? '')).slice(
					0,
					300
				)
			: ''
	);
	await page.waitForTimeout(2000);
	await shot('1-boot');

	// 2..4 core views, driven by the keyboard so they exercise real command wiring
	const step = async (name, keys, selector) => {
		if (!booted) {
			record(name, false, 'skipped: workbench did not boot');
			return;
		}
		try {
			for (const k of keys) {
				await page.keyboard.press(k);
				await page.waitForTimeout(300);
			}
			await page.waitForSelector(selector, { timeout: 15_000 });
			record(name, true);
		} catch (error) {
			record(name, false, `no ${selector} (${String(error).split('\n')[0].slice(0, 120)})`);
		}
		await shot(name.replace(/\W+/g, '-'));
	};

	await step(
		'command palette opens (F1)',
		['F1'],
		'.quick-input-widget:not([style*="display: none"]) .quick-input-list'
	);
	await page.keyboard.press('Escape');
	await step('Settings editor opens (Ctrl+,)', ['Control+Comma'], '.settings-editor');
	// a search with no hits must leave the search box usable, and clearing it must restore the list
	{
		const name = 'Settings search with no results can be cleared';
		try {
			await page.waitForTimeout(1000);
			await page.keyboard.type('zzqqxxnothing');
			await page.waitForSelector('.settings-editor.no-results', { timeout: 10_000 });
			const searchBoxVisible = await page.evaluate(() => {
				const e = document.querySelector('.settings-editor .search-container');
				if (!e) {
					return false;
				}
				const r = e.getBoundingClientRect();
				return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
			});
			await shot('settings-no-results');
			await page.keyboard.press('Control+KeyA');
			await page.keyboard.press('Backspace');
			await page.waitForSelector('.settings-editor:not(.no-results)', { timeout: 10_000 });
			const rows = await page.locator('.settings-editor .settings-tree-container .monaco-list-row').count();
			record(name, searchBoxVisible && rows > 0, `search box visible: ${searchBoxVisible}, rows after clear: ${rows}`);
		} catch (error) {
			record(name, false, String(error).split('\n')[0].slice(0, 160));
		}
	}
	// close the Settings editor so focus is back in the workbench
	await page.keyboard.press('Control+KeyW');
	await page.waitForTimeout(500);
	await step('Extensions view opens (Ctrl+Shift+X)', ['Control+Shift+KeyX'], '.extensions-viewlet');
	await step('Explorer view opens (Ctrl+Shift+E)', ['Control+Shift+KeyE'], '.explorer-viewlet');

	// 5. nothing broke along the way
	record('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
	record('no HTTP 4xx/5xx responses', httpErrors.length === 0, httpErrors.slice(0, 5).join(' | '));
	const unexpected = [...new Set(consoleErrors)].filter(e => !allow.some(re => re.test(e)));
	record(
		'no unexpected console errors',
		unexpected.length === 0,
		unexpected.length
			? `${unexpected.length} distinct; first: ${unexpected[0].slice(0, 200)}`
			: `${new Set(consoleErrors).size} allowed`
	);
	if (unexpected.length) {
		for (const e of unexpected.slice(0, 20)) {
			console.log(`  console.error: ${e.slice(0, 260)}`);
		}
	}
	if (args.includes('--list-invokes')) {
		console.log('Tauri commands called:', JSON.stringify([...invokes.keys()].sort()));
	}

	await browser.close();
	server?.vite.kill();
}

try {
	await main();
} catch (error) {
	record('smoke test ran', false, String(error).slice(0, 2000));
}
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
