/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '@sidex/base/common/event.js';
import { Disposable } from '@sidex/base/common/lifecycle.js';
import Severity from '@sidex/base/common/severity.js';
import { localize } from '@sidex/base/nls.js';
import { IDialogService } from '@sidex/platform/dialogs/common/dialogs.js';
import { InstantiationType, registerSingleton } from '@sidex/platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '@sidex/platform/storage/common/storage.js';
import { IWorkbenchExtensionManagementService } from '../../../../services/extensionManagement/common/extensionManagement.js';
import {
	convertLaunch,
	describeLaunch,
	forgetExtensionTrust,
	type IExtensionMcpServer,
	keepInstalledTrust,
	planExtensionServers,
	sameServers,
	trustKey
} from '../../common/tools/extensionMcpServers.js';
import {
	IExtensionMcpServersService,
	type IResolvedExtensionMcpServers
} from '../../common/tools/extensionMcpServersService.js';
import { parseStoredNames } from '../../common/tools/mcpTools.js';

/** The servers the user allowed to run, as `trustKey`s. */
const TRUSTED_KEY = 'sidex.mcp.trustedExtensionServers';

export class ExtensionMcpServersService extends Disposable implements IExtensionMcpServersService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _collections = new Map<string, readonly IExtensionMcpServer[]>();
	/** Servers refused in this session; asking again on every reload would be a nuisance. */
	private readonly _refused = new Set<string>();
	private _questions: Promise<unknown> = Promise.resolve();

	constructor(
		@IDialogService private readonly _dialogService: IDialogService,
		@IStorageService private readonly _storageService: IStorageService,
		@IWorkbenchExtensionManagementService extensionManagementService: IWorkbenchExtensionManagementService
	) {
		super();
		// An uninstalled extension is a stranger again if it comes back, so it is asked about again.
		this._register(
			extensionManagementService.onDidUninstallExtension(e => {
				if (!e.error) {
					this._forget(e.identifier.id);
				}
			})
		);
	}

	private _forget(extensionId: string): void {
		const prefix = `${extensionId.toLowerCase()}|`;
		for (const key of [...this._refused]) {
			if (key.startsWith(prefix)) {
				this._refused.delete(key);
			}
		}
		const kept = forgetExtensionTrust(this._trusted(), extensionId);
		this._storageService.store(TRUSTED_KEY, JSON.stringify(kept), StorageScope.APPLICATION, StorageTarget.MACHINE);
		// Its servers stop now, not at the next reload of the extension host.
		let removed = false;
		for (const [collectionId, servers] of [...this._collections]) {
			if (servers.some(s => s.extensionId.toLowerCase() === extensionId.toLowerCase())) {
				this._collections.delete(collectionId);
				removed = true;
			}
		}
		if (removed) {
			this._onDidChange.fire();
		}
	}

	forgetUninstalled(installedIds: Iterable<string>): void {
		const trusted = this._trusted();
		const kept = keepInstalledTrust(trusted, installedIds);
		if (kept.length !== trusted.size) {
			this._storageService.store(TRUSTED_KEY, JSON.stringify(kept), StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
	}

	set(collectionId: string, servers: readonly IExtensionMcpServer[]): void {
		const before = this._collections.get(collectionId);
		this._collections.set(collectionId, servers);
		if (before && sameServers(before, servers)) {
			return;
		}
		this._onDidChange.fire();
	}

	delete(collectionId: string): void {
		if (this._collections.delete(collectionId)) {
			this._onDidChange.fire();
		}
	}

	async resolve(reservedNames: ReadonlySet<string>): Promise<IResolvedExtensionMcpServers> {
		// A fixed order keeps the names of clashing servers the same from one load to the next.
		const entries = [...this._collections.values()]
			.flat()
			.sort((a, b) =>
				trustKey(a.extensionId, a.collectionId, a.label).localeCompare(trustKey(b.extensionId, b.collectionId, b.label))
			);
		const { planned, problems } = planExtensionServers(entries, reservedNames);
		const servers = [];
		const origins = new Map<string, string>();
		for (const { server, source } of planned) {
			if (!(await this._isAllowed(source, describeLaunch(server)))) {
				problems.push(`${source.extensionId}: '${source.label}' was not allowed to run.`);
				continue;
			}
			if (!source.prepare) {
				servers.push(server);
				origins.set(server.name, source.extensionId);
				continue;
			}
			try {
				const converted = convertLaunch(server.name, await source.prepare());
				problems.push(...converted.problems.map(p => `${source.extensionId}: ${p}`));
				if (converted.server) {
					servers.push(converted.server);
					origins.set(converted.server.name, source.extensionId);
				}
			} catch (e) {
				problems.push(
					`${source.extensionId}: could not prepare '${source.label}': ${e instanceof Error ? e.message : String(e)}`
				);
			}
		}
		return { servers, origins, problems };
	}

	private _trusted(): Set<string> {
		return new Set(parseStoredNames(this._storageService.get(TRUSTED_KEY, StorageScope.APPLICATION)));
	}

	private _isAllowed(source: IExtensionMcpServer, what: string): Promise<boolean> {
		const key = trustKey(source.extensionId, source.collectionId, source.label);
		if (this._trusted().has(key)) {
			return Promise.resolve(true);
		}
		if (this._refused.has(key)) {
			return Promise.resolve(false);
		}
		// One question at a time, and a server already answered while it waited is not asked about again.
		const answer = this._questions.then(async () => {
			if (this._trusted().has(key)) {
				return true;
			}
			if (this._refused.has(key)) {
				return false;
			}
			const { confirmed } = await this._dialogService.confirm({
				type: Severity.Warning,
				message: localize(
					'sidex.mcp.extension.allow',
					"Allow the extension '{0}' to run the MCP server '{1}'?",
					source.extensionId,
					source.label
				),
				detail: localize(
					'sidex.mcp.extension.allowDetail',
					'It would run: {0}\n\nA server can do anything you can do on this computer, so only allow servers from extensions you trust.',
					what
				),
				primaryButton: localize('sidex.mcp.extension.allowButton', 'Allow')
			});
			if (confirmed) {
				this._storageService.store(
					TRUSTED_KEY,
					JSON.stringify([...this._trusted(), key]),
					StorageScope.APPLICATION,
					StorageTarget.MACHINE
				);
			} else {
				this._refused.add(key);
			}
			return confirmed;
		});
		this._questions = answer.catch(() => undefined);
		return answer;
	}
}

registerSingleton(IExtensionMcpServersService, ExtensionMcpServersService, InstantiationType.Delayed);
