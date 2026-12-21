/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener } from '@sidex/base/browser/dom.js';
import { RunOnceScheduler } from '@sidex/base/common/async.js';
import { decodeBase64 } from '@sidex/base/common/buffer.js';
import { CancellationToken } from '@sidex/base/common/cancellation.js';
import { Disposable, DisposableStore } from '@sidex/base/common/lifecycle.js';
import { isWindows } from '@sidex/base/common/platform.js';
import { joinPath } from '@sidex/base/common/resources.js';
import { URI } from '@sidex/base/common/uri.js';
import { localize, localize2 } from '@sidex/base/nls.js';
import { Action2, registerAction2 } from '@sidex/platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '@sidex/platform/commands/common/commands.js';
import { ContextKeyExpr, IContextKeyService } from '@sidex/platform/contextkey/common/contextkey.js';
import type { IMcpCollectionContribution } from '@sidex/platform/extensions/common/extensions.js';
import { IFileService } from '@sidex/platform/files/common/files.js';
import type { ServicesAccessor } from '@sidex/platform/instantiation/common/instantiation.js';
import { ILogService } from '@sidex/platform/log/common/log.js';
import { IQuickInputService } from '@sidex/platform/quickinput/common/quickInput.js';
import { ISecretStorageService } from '@sidex/platform/secrets/common/secrets.js';
import { IStorageService, StorageScope, StorageTarget } from '@sidex/platform/storage/common/storage.js';
import { IUserDataProfilesService } from '@sidex/platform/userDataProfile/common/userDataProfile.js';
import { IWorkspaceContextService } from '@sidex/platform/workspace/common/workspace.js';
import { invoke } from '@tauri-apps/api/core';
import {
	IWorkbenchContribution,
	registerWorkbenchContribution2,
	WorkbenchPhase
} from '../../../../common/contributions.js';
import { IWorkbenchExtensionManagementService } from '../../../../services/extensionManagement/common/extensionManagement.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import * as extensionsRegistry from '../../../../services/extensions/common/extensionsRegistry.js';
import { mcpActivationEvent, mcpContributionPoint } from '../../../mcp/common/mcpConfiguration.js';
import { IExtensionMcpServersService } from '../../common/tools/extensionMcpServersService.js';
import {
	ILanguageModelToolsService,
	IToolData,
	IToolImpl,
	IToolInvocation,
	IToolResult
} from '../../common/tools/languageModelToolsService.js';
import { type IMcpInput, parseSavedKeys, savedInputKey } from '../../common/tools/mcpInputs.js';
import {
	desktopMcpConfig,
	fillServerInputs,
	formatMcpResult,
	IMcpServer,
	IMcpToolInfo,
	IMcpToolResult,
	isRemoteServer,
	MCP_SERVERS_CHANGED_EVENT,
	mcpInputSchema,
	mcpResultParts,
	mergeServers,
	parseMcpConfig,
	parseStoredNames,
	planConnections,
	planToolRegistrations,
	serverGroupLabel,
	serverOrigins,
	staleWorkspaceServers,
	workspaceOnlyNames
} from '../../common/tools/mcpTools.js';

import './extensionMcpServersService.js';

const LOG = '[sidex-mcp]';

/** Names of the servers taken from a workspace's mcp.json, so they can be dropped once it no longer asks for them. */
const WORKSPACE_SERVERS_KEY = 'sidex.mcp.workspaceServers';

/** Names of the servers extensions provided, removed again once the extension no longer provides them. */
const EXTENSION_SERVERS_KEY = 'sidex.mcp.extensionServers';

const _mcpExtensionPoint = extensionsRegistry.ExtensionsRegistry.registerExtensionPoint(mcpContributionPoint);

/**
 * Runs the MCP servers listed in the user's and the workspace's `mcp.json` and offers their tools to the chat.
 * The desktop `mcp_*` commands own the server processes and the protocol; this side reads the configuration,
 * hands it over, and registers one tool per server tool so the model can call it after the user approves.
 *
 * Servers are handed to the desktop store (`mcp-servers.json`). A server that came only from a workspace's
 * `mcp.json` is removed from it again once that workspace (or file entry) is gone, also after a restart.
 */
const SAVED_INPUT_KEYS = 'sidex.mcp.savedInputKeys';
const CLEAR_SAVED_INPUTS_COMMAND = '_sidex.mcp.clearSavedInputs';

registerAction2(
	class ClearSavedInputsAction extends Action2 {
		constructor() {
			super({
				id: 'sidex.mcp.clearSavedInputs',
				title: localize2('sidexMcpClearInputs', 'MCP: Clear Saved Inputs'),
				f1: true
			});
		}

		async run(accessor: ServicesAccessor): Promise<void> {
			await accessor.get(ICommandService).executeCommand(CLEAR_SAVED_INPUTS_COMMAND);
		}
	}
);

class McpToolsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.sidex.mcpTools';

	private readonly _registrations = this._register(new DisposableStore());
	private readonly _reload = this._register(new RunOnceScheduler(() => void this._load(), 500));
	private readonly _sync = this._register(new RunOnceScheduler(() => void this._syncTools(), 100));
	private _running = false;
	private _dirty = false;
	private _loaded = false;
	/** What the user typed for each server's inputs this session, by `server|input id`; not saved anywhere. */
	private readonly _inputAnswers = new Map<string, string>();
	private _origins: ReadonlyMap<string, string> = new Map();
	/** The configuration last handed to the desktop for each server, by name: only changed ones are reconnected. */
	private readonly _applied = new Map<string, string>();

	constructor(
		@ILanguageModelToolsService private readonly _toolsService: ILanguageModelToolsService,
		@IFileService private readonly _fileService: IFileService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IUserDataProfilesService private readonly _profilesService: IUserDataProfilesService,
		@IStorageService private readonly _storageService: IStorageService,
		@ILogService private readonly _logService: ILogService,
		@IExtensionMcpServersService private readonly _extensionServers: IExtensionMcpServersService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@ISecretStorageService private readonly _secretStorage: ISecretStorageService,
		@IWorkbenchExtensionManagementService private readonly _extensionManagement: IWorkbenchExtensionManagementService
	) {
		super();
		// An extension only registers its MCP servers once it is running, so start the ones that declare a collection.
		this._register(
			_mcpExtensionPoint.setHandler((_extensions, { added }) => {
				for (const { value } of added) {
					for (const collection of Array.isArray(value) ? value : []) {
						this._activateCollection(collection);
					}
				}
			})
		);
		this._register(this._extensionServers.onDidChange(() => this._reload.schedule()));
		this._register(addDisposableListener(window, MCP_SERVERS_CHANGED_EVENT, () => this._sync.schedule()));
		this._register(
			this._fileService.onDidFilesChange(e => {
				if (this._configFiles().some(file => e.affects(file))) {
					this._reload.schedule();
				}
			})
		);
		this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(() => this._reload.schedule()));
		this._register(CommandsRegistry.registerCommand(CLEAR_SAVED_INPUTS_COMMAND, () => this._clearSavedInputs()));
		void this._load();
		void this._forgetUninstalledExtensions();
	}

	/**
	 * An extension can be removed while SideX is closed, or by another window, without the uninstall being seen here.
	 * Once the installed extensions are known, forget the answers given for the ones that are gone; their servers
	 * leave the desktop store through the stale-server cleanup of the load.
	 */
	private async _forgetUninstalledExtensions(): Promise<void> {
		try {
			await this._extensionService.whenInstalledExtensionsRegistered();
			const installed = await this._extensionManagement.getInstalled();
			// An empty list is more likely a failure to read than a machine without extensions; forget nothing then.
			if (installed.length > 0) {
				this._extensionServers.forgetUninstalled(installed.map(e => e.identifier.id));
			}
		} catch (e) {
			console.warn(`${LOG} could not check which extensions are installed`, e);
		}
	}

	private _activateCollection(collection: IMcpCollectionContribution): void {
		if (typeof collection.id !== 'string' || !collection.id) {
			return;
		}
		const activate = () =>
			this._extensionService.activateByEvent(mcpActivationEvent(collection.id)).catch((e: unknown) => {
				console.warn(`${LOG} could not start the extension that provides '${collection.id}'`, e);
			});
		const when = collection.when ? ContextKeyExpr.deserialize(collection.when) : undefined;
		if (!when || this._contextKeyService.contextMatchesRules(when)) {
			void activate();
			return;
		}
		// Not wanted yet: start the extension when its context key holds.
		const waiting = this._register(new DisposableStore());
		waiting.add(
			this._contextKeyService.onDidChangeContext(() => {
				if (this._contextKeyService.contextMatchesRules(when)) {
					waiting.dispose();
					void activate();
				}
			})
		);
	}

	private _workspaceFolder(): URI | undefined {
		return this._workspaceContextService.getWorkspace().folders[0]?.uri;
	}

	private _configFiles(): URI[] {
		const folder = this._workspaceFolder();
		const files = [this._profilesService.defaultProfile.mcpResource];
		if (folder) {
			files.push(joinPath(folder, '.vscode', 'mcp.json'));
		}
		return files;
	}

	private async _readServers(file: URI, workspaceFolder: string | undefined): Promise<IMcpServer[]> {
		let text: string;
		try {
			text = (await this._fileService.readFile(file)).value.toString();
		} catch {
			return []; // no file is the normal case
		}
		const { servers, problems } = parseMcpConfig(text, workspaceFolder);
		for (const problem of problems) {
			this._logService.warn(`${LOG} ${file.toString()}: ${problem}`);
			console.warn(`${LOG} ${file.toString()}: ${problem}`);
		}
		return servers;
	}

	/**
	 * Asks for the `${input:...}` values the servers use and puts them in. An answer is remembered for the session,
	 * so a reload does not ask again. A server whose question is cancelled is left out this time.
	 */
	private async _withInputsFilled(servers: IMcpServer[]): Promise<IMcpServer[]> {
		const ready: IMcpServer[] = [];
		for (const server of servers) {
			if (!server.inputs?.length) {
				ready.push(server);
				continue;
			}
			const answers = new Map<string, string>();
			let cancelled = false;
			for (const input of server.inputs) {
				const key = `${server.name}|${input.id}`;
				let value = this._inputAnswers.get(key);
				if (value === undefined && input.password) {
					value = await this._savedPassword(server.name, input.id);
				}
				if (value === undefined) {
					value = await this._ask(server.name, input);
					if (value === undefined) {
						cancelled = true;
						break;
					}
					if (input.password) {
						await this._savePassword(server.name, input.id, value);
					}
				}
				this._inputAnswers.set(key, value);
				answers.set(input.id, value);
			}
			if (cancelled) {
				this._logService.warn(`${LOG} '${server.name}' was left out: its input was not answered.`);
				console.warn(`${LOG} '${server.name}' was left out: its input was not answered.`);
				continue;
			}
			ready.push(fillServerInputs(server, answers));
		}
		return ready;
	}

	private async _savedPassword(server: string, id: string): Promise<string | undefined> {
		try {
			return (await this._secretStorage.get(savedInputKey(server, id))) || undefined;
		} catch {
			return undefined;
		}
	}

	/** A typed password goes to the secret storage (the OS keyring), not to any file of ours. */
	private async _savePassword(server: string, id: string, value: string): Promise<void> {
		const key = savedInputKey(server, id);
		try {
			await this._secretStorage.set(key, value);
			const keys = new Set(parseSavedKeys(this._storageService.get(SAVED_INPUT_KEYS, StorageScope.APPLICATION)));
			keys.add(key);
			this._storageService.store(
				SAVED_INPUT_KEYS,
				JSON.stringify([...keys]),
				StorageScope.APPLICATION,
				StorageTarget.MACHINE
			);
		} catch (e) {
			console.warn(`${LOG} could not save the password for '${server}'`, e);
		}
	}

	/** Forgets every saved password and the answers of this session, so the next load asks again. */
	private async _clearSavedInputs(): Promise<void> {
		const keys = parseSavedKeys(this._storageService.get(SAVED_INPUT_KEYS, StorageScope.APPLICATION));
		await Promise.all(keys.map(key => this._secretStorage.delete(key).catch(() => undefined)));
		this._storageService.remove(SAVED_INPUT_KEYS, StorageScope.APPLICATION);
		this._inputAnswers.clear();
		await this._load();
	}

	private async _ask(server: string, input: IMcpInput): Promise<string | undefined> {
		const title = localize('sidexMcpInputTitle', "MCP server '{0}'", server);
		if (input.type === 'pickString') {
			const picked = await this._quickInputService.pick(
				input.options.map(label => ({ label, picked: label === input.default })),
				{ title, placeHolder: input.description }
			);
			return picked?.label;
		}
		return this._quickInputService.input({
			title,
			prompt: input.description,
			password: input.password,
			value: input.default,
			ignoreFocusLost: true
		});
	}

	private async _load(): Promise<void> {
		if (this._running) {
			this._dirty = true;
			return;
		}
		this._running = true;
		try {
			do {
				this._dirty = false;
				await this._loadOnce();
			} while (this._dirty);
		} finally {
			this._running = false;
		}
	}

	private async _loadOnce(): Promise<void> {
		const folder = this._workspaceFolder();
		const folderPath = folder?.scheme === 'file' ? folder.fsPath : undefined;
		const [userFile, ...workspaceFiles] = this._configFiles();
		const user = await this._readServers(userFile, folderPath);
		const workspace = (await Promise.all(workspaceFiles.map(f => this._readServers(f, folderPath)))).flat();
		const fileServers = mergeServers(user, workspace);
		// An extension's server never replaces one from a file, and it only runs once the user allowed it.
		const provided = await this._extensionServers.resolve(new Set(fileServers.map(s => s.name)));
		for (const problem of provided.problems) {
			this._logService.warn(`${LOG} ${problem}`);
			console.warn(`${LOG} ${problem}`);
		}
		const servers = await this._withInputsFilled([...fileServers, ...provided.servers]);
		this._origins = serverOrigins(user, workspace, provided.origins);

		const reloading = this._loaded;
		this._loaded = true;

		// The desktop store is not read at startup, and saving without reading would drop servers saved earlier.
		await invoke('mcp_reload_config').catch((e: unknown) => console.warn(`${LOG} could not load saved servers`, e));

		await this._removeStaleServers(WORKSPACE_SERVERS_KEY, servers, workspaceOnlyNames(user, workspace));
		await this._removeStaleServers(
			EXTENSION_SERVERS_KEY,
			servers,
			provided.servers.map(s => s.name)
		);

		for (const name of [...this._applied.keys()]) {
			if (!servers.some(s => s.name === name)) {
				this._applied.delete(name);
			}
		}
		const signatures = servers.map(s => JSON.stringify(desktopMcpConfig(s, isWindows)));
		const { keep } = planConnections(
			servers.map((s, i) => ({ name: s.name, signature: signatures[i] })),
			this._applied
		);
		const unchanged = new Set(keep);
		const running = new Set(
			(await invoke<{ name: string; connected: boolean }[]>('mcp_list_servers').catch(() => []))
				.filter(s => s.connected)
				.map(s => s.name)
		);
		const connected = await Promise.all(
			servers.map(async (server, i) => {
				if (unchanged.has(server.name)) {
					return running.has(server.name);
				}
				const ok = await this._connect(server);
				if (ok) {
					this._applied.set(server.name, signatures[i]);
				}
				return ok;
			})
		);
		const tools = await invoke<IMcpToolInfo[]>('mcp_list_tools').catch((e: unknown) => {
			console.error(`${LOG} could not list tools`, e);
			return [] as IMcpToolInfo[];
		});
		const live = new Set(servers.filter((_, i) => connected[i]).map(s => s.name));
		// Swap the tools in one step now that the servers are back. Clearing them before reconnecting would
		// leave the chat without MCP tools for as long as a server takes to start, and a reload does that again.
		this._registrations.clear();
		const taken = new Set<string>(Array.from(this._toolsService.getTools(undefined), t => t.id));
		const planned = planToolRegistrations(tools, taken, live);
		const perServer = new Map<string, number>();
		for (const { id, tool } of planned) {
			this._registrations.add(this._registerTool(id, tool));
			perServer.set(tool.server, (perServer.get(tool.server) ?? 0) + 1);
		}
		const count = planned.length;
		// One line per server, so a missing tool list can be traced to the server that did not connect.
		servers.forEach((server, i) => {
			const transport = isRemoteServer(server) ? server.type : 'stdio';
			console.info(
				`${LOG}   ${server.name} (${transport}): ` +
					(connected[i]
						? `${unchanged.has(server.name) ? 'unchanged, ' : ''}connected, ${perServer.get(server.name) ?? 0} tool(s) registered`
						: 'not connected')
			);
		});
		console.info(
			`${LOG} ${servers.length} server(s) configured, ${live.size} connected, ${count} tool(s) registered` +
				(reloading ? ' (reloaded)' : '')
		);
	}

	/**
	 * Registers the chat tools of whatever the desktop has connected right now, without touching the servers.
	 * The Plugins settings switch servers on and off behind this contribution's back; asking the desktop is
	 * what keeps the tool list honest. A full load in progress lists the tools itself when it finishes.
	 */
	private async _syncTools(): Promise<void> {
		if (this._running) {
			return;
		}
		let tools: IMcpToolInfo[];
		try {
			tools = await invoke<IMcpToolInfo[]>('mcp_list_tools');
		} catch (e) {
			console.warn(`${LOG} could not list tools`, e);
			return;
		}
		if (this._running) {
			return;
		}
		this._registrations.clear();
		const taken = new Set<string>(Array.from(this._toolsService.getTools(undefined), t => t.id));
		const planned = planToolRegistrations(tools, taken);
		for (const { id, tool } of planned) {
			this._registrations.add(this._registerTool(id, tool));
		}
		console.info(`${LOG} Plugins change: ${planned.length} tool(s) registered`);
	}

	/** Removes the servers an earlier run took from `key`'s source that it no longer asks for. */
	private async _removeStaleServers(
		key: string,
		current: readonly IMcpServer[],
		ownNames: readonly string[]
	): Promise<void> {
		const previous = parseStoredNames(this._storageService.get(key, StorageScope.APPLICATION));
		const stale = staleWorkspaceServers(previous, current);
		const failed: string[] = [];
		for (const name of stale) {
			try {
				await invoke('mcp_remove_server', { serverName: name });
			} catch (e) {
				failed.push(name); // try again on the next load
				console.warn(`${LOG} could not remove '${name}'`, e);
			}
		}
		this._storageService.store(
			key,
			JSON.stringify([...ownNames, ...failed]),
			StorageScope.APPLICATION,
			StorageTarget.MACHINE
		);
	}

	private async _connect(server: IMcpServer): Promise<boolean> {
		const started = Date.now();
		try {
			// The desktop store rejects a name it already has, so replace the entry first.
			await invoke('mcp_remove_server', { serverName: server.name });
			await invoke('mcp_add_server', { config: desktopMcpConfig(server, isWindows) });
			await invoke('mcp_connect', { serverName: server.name });
			return true;
		} catch (e) {
			const seconds = Math.round((Date.now() - started) / 1000);
			console.error(
				`${LOG} could not start '${server.name}' after ${seconds}s: ${e instanceof Error ? e.message : String(e)}`
			);
			return false;
		}
	}

	private _registerTool(id: string, tool: IMcpToolInfo) {
		const data: IToolData = {
			id,
			displayName: `${tool.server}: ${tool.name}`,
			userDescription: tool.description || tool.name,
			modelDescription: tool.description || `${tool.name} (from the MCP server ${tool.server})`,
			source: {
				type: 'mcp',
				label: serverGroupLabel(tool.server, this._origins.get(tool.server)),
				serverLabel: tool.server,
				instructions: undefined,
				collectionId: 'sidex.mcp',
				definitionId: tool.server
			},
			inputSchema: mcpInputSchema(tool.inputSchema)
		};
		const impl: IToolImpl = {
			prepareToolInvocation: async context => ({
				invocationMessage: localize('sidex.mcp.running', 'Running {0}', `${tool.server}: ${tool.name}`),
				confirmationMessages: {
					title: localize('sidex.mcp.confirm', 'Run the MCP tool {0}?', `${tool.server}: ${tool.name}`),
					message: ['```json', JSON.stringify(context.parameters, null, 2), '```'].join('\n')
				}
			}),
			invoke: (invocation, _countTokens, _progress, token) => this._call(tool, invocation, token)
		};
		return this._toolsService.registerTool(data, impl);
	}

	private async _call(tool: IMcpToolInfo, invocation: IToolInvocation, token: CancellationToken): Promise<IToolResult> {
		const result = await invoke<IMcpToolResult>('mcp_call_tool', {
			server: tool.server,
			toolName: tool.name,
			arguments: invocation.parameters ?? {}
		});
		if (token.isCancellationRequested) {
			throw new Error('Cancelled');
		}
		const text = formatMcpResult(result);
		if (result.isError) {
			throw new Error(text);
		}
		return {
			content: mcpResultParts(result).map(part =>
				part.kind === 'image'
					? { kind: 'data' as const, value: { mimeType: part.mimeType, data: decodeBase64(part.base64) } }
					: { kind: 'text' as const, value: part.value }
			)
		};
	}
}

registerWorkbenchContribution2(McpToolsContribution.ID, McpToolsContribution, WorkbenchPhase.Eventually);
