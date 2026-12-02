#!/usr/bin/env node
/**
 * One-time setup for `bun run smoke:boot`: installs Playwright and its Chromium into
 * <home>/.cache/sidex-playwright, outside the Bun workspace (npm cannot install into it
 * because of the `workspace:` protocol, and this keeps package.json and bun.lock clean).
 * Uses only Node, so it behaves the same on Windows, macOS and Linux.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const dir = join(homedir(), '.cache', 'sidex-playwright');
mkdirSync(dir, { recursive: true });

const run = (cmd, args) => {
	// npm is npm.cmd on Windows, which needs a shell; the Playwright CLI is run with this same Node.
	const r = spawnSync(cmd, args, { stdio: 'inherit', shell: cmd === 'npm' && process.platform === 'win32' });
	if (r.status !== 0) {
		process.exit(r.status ?? 1);
	}
};

run('npm', ['install', '--prefix', dir, 'playwright']);
run(process.execPath, [join(dir, 'node_modules', 'playwright', 'cli.js'), 'install', 'chromium']);
console.log(`\nInstalled to ${dir}. Now run: bun run smoke:boot`);
