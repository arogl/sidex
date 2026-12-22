import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	asksForSignIn,
	errorMessage,
	formatServerOutput,
	type IMcpServerRow,
	isRemoteTransport,
	isSignedIn,
	newServerConfig,
	oauthAction,
	splitCommandLine,
	toServerRows
} from '../settings/sections/mcpServerList.js';

describe('toServerRows', () => {
	test('turns the desktop statuses into rows with a status and a toggle state', () => {
		expect(
			toServerRows([
				{ name: 'fs', transport: 'stdio', connected: true, toolCount: 3 },
				{ name: 'web', transport: 'http', connected: false, toolCount: 0 }
			])
		).toEqual([
			{ name: 'fs', transport: 'stdio', status: 'running', toolCount: 3, enabled: true },
			{ name: 'web', transport: 'http', status: 'stopped', toolCount: 0, enabled: false }
		]);
	});
	test('is empty for anything that is not a list, and skips entries without a name', () => {
		expect(toServerRows(null)).toEqual([]);
		expect(toServerRows({ a: 1 })).toEqual([]);
		expect(toServerRows([null, 4, { connected: true }, { name: 'ok' }])).toEqual([
			{ name: 'ok', transport: 'stdio', status: 'stopped', toolCount: 0, enabled: false }
		]);
	});
});

describe('splitCommandLine', () => {
	test('splits on spaces and keeps quoted text together', () => {
		expect(splitCommandLine('npx -y @scope/server')).toEqual(['npx', '-y', '@scope/server']);
		expect(splitCommandLine(`node "my server.js" --name='a b'`)).toEqual(['node', 'my server.js', '--name=a b']);
		expect(splitCommandLine('  a   b  ')).toEqual(['a', 'b']);
		expect(splitCommandLine('a "" b')).toEqual(['a', '', 'b']);
		expect(splitCommandLine('')).toEqual([]);
	});
});

describe('newServerConfig', () => {
	test('puts the words after the command before the arguments, as the placeholder suggests', () => {
		expect(newServerConfig({ name: ' fs ', command: 'npx -y @scope/fs', args: '--root /work' }, false)).toEqual({
			name: 'fs',
			command: 'npx',
			args: ['-y', '@scope/fs', '--root', '/work'],
			env: {},
			transport: 'stdio'
		});
	});
	test('wraps a Windows shim in cmd the same way mcp.json servers are', () => {
		expect(newServerConfig({ name: 'fs', command: 'npx -y x', args: '' }, true)).toEqual({
			name: 'fs',
			command: 'cmd',
			args: ['/c', 'npx', '-y', 'x'],
			env: {},
			transport: 'stdio'
		});
	});
	test('needs a name and a command', () => {
		expect(newServerConfig({ name: '', command: 'x', args: '' }, false)).toBeUndefined();
		expect(newServerConfig({ name: 'a', command: '  ', args: '' }, false)).toBeUndefined();
	});
});

describe('errorMessage', () => {
	test('reads the strings Tauri rejects with, and errors', () => {
		expect(errorMessage("Server 'a' already exists")).toBe("Server 'a' already exists");
		expect(errorMessage(new Error('boom'))).toBe('boom');
	});
});

describe('formatServerOutput', () => {
	test('joins the lines and says so when there are none', () => {
		expect(formatServerOutput(['a', 'b'])).toBe('a\nb');
		expect(formatServerOutput([])).toBe('This server has not printed anything.');
		expect(formatServerOutput(null)).toBe('This server has not printed anything.');
		expect(formatServerOutput(['a', 4, null])).toBe('a');
	});
});

describe('the Plugins section talks to the desktop commands the way they are declared', () => {
	const src = readFileSync(join(import.meta.dir, '..', 'settings/sections/pluginsSection.ts'), 'utf8');
	test('connect, disconnect, output, remove and the sign-in status pass serverName, not name', () => {
		expect(src).not.toMatch(/\{ name: server\.name \}/);
		expect(src.match(/\{ serverName: server\.name \}/g)).toHaveLength(4);
		expect(src).toContain("'mcp_oauth_status', { serverName: server.name }");
		expect(src).toContain("'mcp_remove_server', { serverName: server.name }");
	});
	test('signing in and out pass serverName and then connect the server', () => {
		expect(src).toContain("invoke('mcp_oauth_sign_in', { serverName: name })");
		expect(src).toContain("invoke('mcp_connect', { serverName: name })");
		expect(src).toContain("invoke('mcp_oauth_sign_out', { serverName: name })");
	});
	test('the output button reads mcp_server_output with serverName', () => {
		expect(src).toContain("'mcp_server_output', { serverName: server.name }");
	});
	test('adding sends a config object and then connects it', () => {
		expect(src).toContain("invoke('mcp_add_server', { config })");
		expect(src).toContain("invoke('mcp_connect', { serverName: config.name })");
	});
});

describe('adding a server whose name is taken', () => {
	test('reports the failure in the form, not on the existing server row', () => {
		const src = readFileSync(join(import.meta.dir, '../settings/sections/pluginsSection.ts'), 'utf8');
		const add = src.slice(src.indexOf("invoke('mcp_add_server'"), src.indexOf('private _createRow'));
		expect(add).toContain('this._showFormError(errorMessage(error))');
		// Only the connect step may record an error against the server's own row.
		expect(add.match(/this\._errors\.set/g)).toHaveLength(1);
		expect(add.indexOf('this._errors.set')).toBeGreaterThan(add.indexOf("invoke('mcp_connect'"));
	});
});

describe('signing in to a server from Settings', () => {
	const row = (transport: string, signedIn?: boolean): IMcpServerRow => ({
		name: 'svc',
		transport,
		status: 'stopped',
		toolCount: 0,
		enabled: false,
		signedIn
	});
	const asked =
		'MCP server \'svc\' answered HTTP 401 Unauthorized. It signs in with OAuth at auth.example.com: sign in to this server, or use credentials under "headers" in mcp.json';

	test('only servers that run over the network can sign in', () => {
		expect(isRemoteTransport('http')).toBe(true);
		expect(isRemoteTransport('sse')).toBe(true);
		expect(isRemoteTransport('stdio')).toBe(false);
	});

	test('reads the desktop answer about a saved sign-in', () => {
		expect(isSignedIn({ signedIn: true, expiresAt: 5 })).toBe(true);
		expect(isSignedIn({ signedIn: false })).toBe(false);
		expect(isSignedIn(null)).toBe(false);
		expect(isSignedIn('yes')).toBe(false);
	});

	test('recognises a failure that asks for an OAuth sign-in', () => {
		expect(asksForSignIn(asked)).toBe(true);
		expect(asksForSignIn('It asks for an OAuth sign-in, but Could not find where to sign in: x')).toBe(true);
		expect(asksForSignIn("MCP server 'svc' answered HTTP 401 Unauthorized. It wants credentials")).toBe(false);
		expect(asksForSignIn(undefined)).toBe(false);
	});

	test('offers Sign out when signed in, Sign in when the server asked for it, and nothing otherwise', () => {
		expect(oauthAction(row('http', true), undefined)).toBe('sign-out');
		expect(oauthAction(row('sse', true), asked)).toBe('sign-out');
		expect(oauthAction(row('http', false), asked)).toBe('sign-in');
		expect(oauthAction(row('http', false), undefined)).toBeUndefined();
		expect(oauthAction(row('http'), 'Could not reach MCP server')).toBeUndefined();
		expect(oauthAction(row('stdio', true), asked)).toBeUndefined();
	});
});
