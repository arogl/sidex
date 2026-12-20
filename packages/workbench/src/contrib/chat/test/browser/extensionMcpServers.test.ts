import { describe, expect, keepInstalledTrust, test } from 'bun:test';
import {
	convertLaunch,
	describeLaunch,
	type IExtensionMcpServer,
	keepInstalledTrust,
	planExtensionServers,
	trustKey
} from '../../common/tools/extensionMcpServers.js';

const STDIO = 1;
const HTTP = 2;

type Launch = IExtensionMcpServer['launch'];

function stdio(over: Record<string, unknown> = {}): Launch {
	return {
		type: STDIO,
		command: 'node',
		args: ['server.js'],
		env: {},
		cwd: undefined,
		envFile: undefined,
		sandbox: undefined,
		...over
	} as unknown as Launch;
}

function http(over: Record<string, unknown> = {}): Launch {
	return {
		type: HTTP,
		uri: { scheme: 'https', authority: 'example.com', path: '/mcp', query: '', fragment: '' },
		headers: [],
		...over
	} as unknown as Launch;
}

function entry(label: string, launch: Launch, extensionId = 'pub.ext'): IExtensionMcpServer {
	return { extensionId, collectionId: `${extensionId}/c`, label, launch };
}

describe('convertLaunch', () => {
	test('turns a stdio launch into a stdio server', () => {
		const { server, problems } = convertLaunch('s', stdio({ env: { A: 'b', N: 3, GONE: null } }));
		expect(problems).toEqual([]);
		expect(server).toEqual({ name: 's', command: 'node', args: ['server.js'], env: { A: 'b', N: '3' } });
	});

	test('turns an http launch into an http server and keeps its headers', () => {
		const { server } = convertLaunch('r', http({ headers: [['Authorization', 'Bearer x']] }));
		expect(server).toEqual({
			name: 'r',
			type: 'http',
			url: 'https://example.com/mcp',
			headers: { Authorization: 'Bearer x' }
		});
	});

	test('keeps the query of the address and reads the sse transport', () => {
		const uri = { scheme: 'http', authority: 'localhost:3001', path: '/sse', query: 'k=1', fragment: '' };
		const { server } = convertLaunch('r', http({ uri, transport: 'sse' }));
		expect(server).toMatchObject({ type: 'sse', url: 'http://localhost:3001/sse?k=1' });
	});

	test('skips what SideX cannot run, and says why', () => {
		for (const launch of [
			http({ oauth: { clientId: 'x' } }),
			http({ uri: { scheme: 'file', authority: '', path: '/x', query: '', fragment: '' } }),
			stdio({ command: '  ' }),
			stdio({ cwd: '/work' }),
			stdio({ envFile: '/work/.env' })
		]) {
			const { server, problems } = convertLaunch('s', launch);
			expect(server).toBeUndefined();
			expect(problems).toHaveLength(1);
		}
	});

	test('rejects a transport it does not know', () => {
		expect(convertLaunch('s', { type: 99 } as unknown as Launch).server).toBeUndefined();
	});
});

describe('planExtensionServers', () => {
	test('names a server by its label', () => {
		const { planned, problems } = planExtensionServers([entry('Docs', stdio())], new Set());
		expect(problems).toEqual([]);
		expect(planned.map(p => p.server.name)).toEqual(['Docs']);
	});

	test('leaves out a server whose name mcp.json already uses', () => {
		const { planned, problems } = planExtensionServers([entry('fs', stdio())], new Set(['fs']));
		expect(planned).toEqual([]);
		expect(problems[0]).toContain('mcp.json already defines');
	});

	test('tells two extensions using the same label apart', () => {
		const { planned } = planExtensionServers(
			[entry('Docs', stdio(), 'a.one'), entry('Docs', stdio(), 'b.two'), entry('Docs', stdio(), 'b.two')],
			new Set()
		);
		expect(planned.map(p => p.server.name)).toEqual(['Docs', 'Docs (b.two)', 'Docs (b.two) 2']);
	});

	test('reports a server it cannot run and carries on with the rest', () => {
		const { planned, problems } = planExtensionServers(
			[entry('bad', http({ oauth: {} })), entry('good', stdio())],
			new Set()
		);
		expect(planned.map(p => p.server.name)).toEqual(['good']);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain('pub.ext');
	});

	test('keeps the extension server each planned server came from', () => {
		const source = entry('Docs', stdio());
		expect(planExtensionServers([source], new Set()).planned[0].source).toBe(source);
	});
});

describe('trust', () => {
	test('a key is the same however the extension id is cased, and differs per server', () => {
		expect(trustKey('Pub.Ext', 'c', 'a')).toBe(trustKey('pub.ext', 'c', 'a'));
		expect(trustKey('pub.ext', 'c', 'a')).not.toBe(trustKey('pub.ext', 'c', 'b'));
		expect(trustKey('pub.ext', 'c', 'a')).not.toBe(trustKey('other.ext', 'c', 'a'));
	});

	test('describes what would run', () => {
		expect(describeLaunch({ name: 'a', command: 'npx', args: ['-y', 'x'], env: {} })).toBe('npx -y x');
		expect(describeLaunch({ name: 'a', type: 'http', url: 'https://e.com/mcp', headers: {} })).toBe(
			'https://e.com/mcp'
		);
	});
});

describe('keepInstalledTrust', () => {
	test('keeps answers of installed extensions, whatever the case of their id', () => {
		const trusted = ['pub.ext|c|a', 'other.ext|d|b', 'gone.ext|e|c'];
		expect(keepInstalledTrust(trusted, ['Pub.Ext', 'OTHER.ext'])).toEqual(['pub.ext|c|a', 'other.ext|d|b']);
	});

	test('drops everything when no extension is installed, and ignores a damaged entry', () => {
		expect(keepInstalledTrust(['pub.ext|c|a', 'junk'], [])).toEqual([]);
		expect(keepInstalledTrust(['junk'], ['junk'])).toEqual([]);
	});
});
