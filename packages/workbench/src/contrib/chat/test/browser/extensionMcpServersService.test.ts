import { describe, expect, test } from 'bun:test';
import { Emitter } from '@sidex/base/common/event.js';
import { ExtensionMcpServersService } from '../../browser/tools/extensionMcpServersService.js';
import type { IExtensionMcpServer } from '../../common/tools/extensionMcpServers.js';

type Launch = IExtensionMcpServer['launch'];

const launch = (command = 'node'): Launch =>
	({
		type: 1,
		command,
		args: [],
		env: {},
		cwd: undefined,
		envFile: undefined,
		sandbox: undefined
	}) as unknown as Launch;

function entry(label: string, over: Partial<IExtensionMcpServer> = {}): IExtensionMcpServer {
	return {
		extensionId: 'pub.ext',
		collectionId: 'ext.pub.ext/c',
		label,
		launch: launch(),
		...over
	};
}

function setup(answers: boolean[]) {
	const asked: string[] = [];
	const store = new Map<string, string>();
	const dialogs = {
		confirm: async (c: { message: string }) => {
			asked.push(c.message);
			return { confirmed: answers.shift() ?? false };
		}
	};
	const storage = {
		get: (key: string) => store.get(key),
		store: (key: string, value: string) => void store.set(key, value)
	};
	const uninstalled = new Emitter<{ identifier: { id: string }; error?: string }>();
	const management = { onDidUninstallExtension: uninstalled.event };
	const service = new ExtensionMcpServersService(dialogs as any, storage as any, management as any);
	return { service, asked, store, uninstalled };
}

describe('ExtensionMcpServersService', () => {
	test('asks before a server runs, and remembers an allowed one', async () => {
		const { service, asked } = setup([true]);
		service.set('c', [entry('Docs')]);
		expect((await service.resolve(new Set())).servers.map(s => s.name)).toEqual(['Docs']);
		expect((await service.resolve(new Set())).servers.map(s => s.name)).toEqual(['Docs']);
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain('pub.ext');
		expect(asked[0]).toContain('Docs');
	});

	test('publishing the same servers again does not report a change', () => {
		const { service } = setup([]);
		let changes = 0;
		service.onDidChange(() => changes++);
		service.set('c', [entry('Docs')]);
		service.set('c', [entry('Docs', { prepare: async () => launch() })]);
		service.set('c', [entry('Docs')]);
		expect(changes).toBe(1);
	});

	test('reports a change when a server is added, renamed or launched differently', () => {
		const { service } = setup([]);
		let changes = 0;
		service.onDidChange(() => changes++);
		service.set('c', [entry('Docs')]);
		service.set('c', [entry('Docs'), entry('More')]);
		service.set('c', [entry('Docs'), entry('Other')]);
		service.set('c', [entry('Docs'), entry('Other', { launch: launch({ command: 'other' }) })]);
		expect(changes).toBe(4);
	});

	test('uninstalling an extension takes its servers away at once', async () => {
		const { service, uninstalled } = setup([true, true]);
		let changes = 0;
		service.onDidChange(() => changes++);
		service.set('c', [entry('Docs')]);
		service.set('d', [entry('Keep', { extensionId: 'other.ext', collectionId: 'ext.other.ext/d' })]);
		await service.resolve(new Set());
		changes = 0;
		uninstalled.fire({ identifier: { id: 'Pub.Ext' } });
		expect(changes).toBe(1);
		// The other extension's server is untouched.
		expect((await service.resolve(new Set())).servers.map(s => s.name)).toEqual(['Keep']);
	});

	test('asks again when an extension comes back after being uninstalled', async () => {
		const { service, asked, uninstalled } = setup([true, true]);
		service.set('c', [entry('Docs')]);
		await service.resolve(new Set());
		uninstalled.fire({ identifier: { id: 'Pub.Ext' } });
		service.set('c', [entry('Docs')]); // installed again
		await service.resolve(new Set());
		expect(asked).toHaveLength(2);
	});

	test('forgets answers for extensions that are no longer installed', async () => {
		const { service, asked } = setup([true, true, true]);
		service.set('c', [entry('Docs')]);
		service.set('d', [entry('Other', { extensionId: 'other.ext', collectionId: 'ext.other.ext/d' })]);
		await service.resolve(new Set()); // both allowed
		service.forgetUninstalled(['Other.Ext']); // pub.ext is gone
		await service.resolve(new Set());
		expect(asked).toHaveLength(3); // only pub.ext is asked about again
		expect(asked[2]).toContain('pub.ext');
	});

	test('keeps what was allowed when another extension is uninstalled or the uninstall failed', async () => {
		const { service, asked, uninstalled } = setup([true]);
		service.set('c', [entry('Docs')]);
		await service.resolve(new Set());
		uninstalled.fire({ identifier: { id: 'other.ext' } });
		uninstalled.fire({ identifier: { id: 'pub.ext' }, error: 'failed' });
		await service.resolve(new Set());
		expect(asked).toHaveLength(1);
	});

	test('leaves out a refused server and does not ask again in the same session', async () => {
		const { service, asked } = setup([false, true]);
		service.set('c', [entry('Docs')]);
		expect((await service.resolve(new Set())).servers).toEqual([]);
		expect((await service.resolve(new Set())).servers).toEqual([]);
		expect(asked).toHaveLength(1);
	});

	test('an allowed server stays allowed after a restart, but only that server', async () => {
		const first = setup([true]);
		first.service.set('c', [entry('Docs')]);
		await first.service.resolve(new Set());
		const second = setup([false]);
		for (const [k, v] of first.store) {
			second.store.set(k, v);
		}
		second.service.set('c', [entry('Docs'), entry('Other')]);
		expect((await second.service.resolve(new Set())).servers.map(s => s.name)).toEqual(['Docs']);
		expect(second.asked).toHaveLength(1);
		expect(second.asked[0]).toContain('Other');
	});

	test("runs the extension's own resolution only after the server is allowed", async () => {
		let prepared = 0;
		const prepare = async () => {
			prepared++;
			return launch('resolved');
		};
		const refused = setup([false]);
		refused.service.set('c', [entry('Docs', { prepare })]);
		await refused.service.resolve(new Set());
		expect(prepared).toBe(0);

		const allowed = setup([true]);
		allowed.service.set('c', [entry('Docs', { prepare })]);
		const { servers } = await allowed.service.resolve(new Set());
		expect(prepared).toBe(1);
		expect(servers[0]).toMatchObject({ command: 'resolved' });
	});

	test('a failing resolution is reported and does not stop the other servers', async () => {
		const { service } = setup([true, true]);
		service.set('c', [
			entry('Bad', {
				prepare: async () => {
					throw new Error('no token');
				}
			}),
			entry('Good')
		]);
		const { servers, problems } = await service.resolve(new Set());
		expect(servers.map(s => s.name)).toEqual(['Good']);
		expect(problems.join('\n')).toContain('no token');
	});

	test('questions are asked one at a time', async () => {
		let open = 0;
		let most = 0;
		const dialogs = {
			confirm: async () => {
				most = Math.max(most, ++open);
				await new Promise(r => setTimeout(r, 5));
				open--;
				return { confirmed: true };
			}
		};
		const store = new Map<string, string>();
		const storage = { get: (k: string) => store.get(k), store: (k: string, v: string) => void store.set(k, v) };
		const management = { onDidUninstallExtension: new Emitter<never>().event };
		const service = new ExtensionMcpServersService(dialogs as any, storage as any, management as any);
		service.set('a', [entry('One'), entry('Two')]);
		service.set('b', [entry('Three')]);
		await Promise.all([service.resolve(new Set()), service.resolve(new Set())]);
		expect(most).toBe(1);
	});

	test('tells listeners when a collection changes or goes away', () => {
		const { service } = setup([]);
		let fired = 0;
		service.onDidChange(() => fired++);
		service.set('c', [entry('Docs')]);
		service.delete('c');
		service.delete('c'); // nothing to remove, nothing to report
		expect(fired).toBe(2);
	});
});
