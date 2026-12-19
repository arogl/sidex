/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mapFindFirst } from '@sidex/base/common/arraysFind.js';
import { Disposable } from '@sidex/base/common/lifecycle.js';
import { UriComponents } from '@sidex/base/common/uri.js';
import { ContextKeyExpr, IContextKeyService } from '@sidex/platform/contextkey/common/contextkey.js';
import { ExtensionIdentifier } from '@sidex/platform/extensions/common/extensions.js';
import { LogLevel } from '@sidex/platform/log/common/log.js';
import { IWorkspaceContextService } from '@sidex/platform/workspace/common/workspace.js';
import { IExtensionMcpServer } from '../../contrib/chat/common/tools/extensionMcpServers.js';
import { IExtensionMcpServersService } from '../../contrib/chat/common/tools/extensionMcpServersService.js';
import {
	extensionPrefixedIdentifier,
	McpCollectionDefinition,
	McpConnectionState,
	McpServerDefinition
} from '../../contrib/mcp/common/mcpTypes.js';
import { IExtensionService } from '../../services/extensions/common/extensions.js';
import { extHostNamedCustomer, IExtHostContext } from '../../services/extensions/common/extHostCustomers.js';
import { Proxied } from '../../services/extensions/common/proxyIdentifier.js';
import {
	ExtHostContext,
	ExtHostMcpShape,
	IAuthMetadataSource,
	IMcpAuthenticationDetails,
	IMcpAuthenticationOptions,
	MainContext,
	MainThreadMcpShape
} from '../common/extHost.protocol.js';

interface IPublishedCollection {
	readonly collection: McpCollectionDefinition.FromExtHost;
	readonly entries: readonly IExtensionMcpServer[];
}

/**
 * Receives the MCP servers extensions provide. SideX's MCP client lives in the desktop backend, so unlike VS Code
 * the servers are not started through the extension host: each definition is handed to
 * {@link IExtensionMcpServersService}, which the MCP tools contribution runs through the same `mcp_*` commands
 * it uses for `mcp.json`. That leaves the pieces that need an MCP connection from the main thread (sign-in,
 * the gateway, message relaying) answered with "not available".
 */
@extHostNamedCustomer(MainContext.MainThreadMcp)
export class MainThreadMcp extends Disposable implements MainThreadMcpShape {
	private readonly _proxy: Proxied<ExtHostMcpShape>;
	private readonly _published = new Map<string, IPublishedCollection>();

	constructor(
		extHostContext: IExtHostContext,
		@IExtensionMcpServersService private readonly _servers: IExtensionMcpServersService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService
	) {
		super();
		this._proxy = extHostContext.getProxy(ExtHostContext.ExtHostMcp);
		// A collection can ask to be offered only while a context key holds, so look again when keys change.
		this._register(
			this._contextKeyService.onDidChangeContext(() => {
				for (const id of this._published.keys()) {
					this._publish(id);
				}
			})
		);
	}

	override dispose(): void {
		// The extension host is gone, so its servers are too.
		for (const id of [...this._published.keys()]) {
			this._servers.delete(id);
		}
		this._published.clear();
		super.dispose();
	}

	$upsertMcpCollection(
		collection: McpCollectionDefinition.FromExtHost,
		servers: McpServerDefinition.Serialized[]
	): void {
		const entries = servers.map(def => this._entry(collection, def));
		this._published.set(collection.id, { collection, entries });
		this._publish(collection.id);
	}

	$deleteMcpCollection(collectionId: string): void {
		this._published.delete(collectionId);
		this._servers.delete(collectionId);
	}

	// The extension host marks every collection an extension registers as `isTrustedByDefault`, and VS Code takes
	// installing the extension as the user's decision. SideX asks anyway, once per server, because a stdio server
	// is a program that runs with the user's rights; so that flag is deliberately not passed on.
	private _entry(
		collection: McpCollectionDefinition.FromExtHost,
		def: McpServerDefinition.Serialized
	): IExtensionMcpServer {
		return {
			extensionId: collection.extensionId,
			collectionId: collection.id,
			label: def.label,
			launch: def.launch,
			prepare: async () => {
				let launch = def.launch;
				if (collection.canResolveLaunch) {
					launch = (await this._proxy.$resolveMcpLaunch(collection.id, def.label)) ?? launch;
				}
				if (def.variableReplacement) {
					launch = await this._proxy.$substituteVariables(this._folderFor(def), launch);
				}
				if (def.environmentVariableExpansion) {
					launch = await this._proxy.$expandEnvironmentVariables(launch, def.environmentVariableExpansion);
				}
				return launch;
			}
		};
	}

	private _folderFor(def: McpServerDefinition.Serialized): UriComponents | undefined {
		return def.variableReplacement?.folder?.uri ?? this._workspaceContextService.getWorkspace().folders[0]?.uri;
	}

	/** Offers the collection unless its `when` clause (from the extension's manifest) does not hold. */
	private _publish(collectionId: string): void {
		const published = this._published.get(collectionId);
		if (!published) {
			return;
		}
		const when = this._whenClause(published.collection);
		if (when && !this._contextKeyService.contextMatchesRules(when)) {
			this._servers.delete(collectionId);
		} else {
			this._servers.set(collectionId, published.entries);
		}
	}

	private _whenClause({ extensionId, id }: McpCollectionDefinition.FromExtHost) {
		const extension = new ExtensionIdentifier(extensionId);
		const text = mapFindFirst(this._extensionService.extensions, e =>
			ExtensionIdentifier.equals(extension, e.identifier)
				? e.contributes?.mcpServerDefinitionProviders?.find(p => extensionPrefixedIdentifier(extension, p.id) === id)
						?.when
				: undefined
		);
		return text ? ContextKeyExpr.deserialize(text) : undefined;
	}

	// The calls below belong to VS Code's own MCP connection, which SideX does not use: the desktop client
	// owns the connection. They are answered so an extension waiting on one is not left hanging.

	async $checkMcpServerAllowed(_id: number, _url: string): Promise<string | undefined> {
		return undefined;
	}

	$onDidChangeState(_id: number, _state: McpConnectionState): void {}

	$onDidPublishLog(_id: number, _level: LogLevel, _log: string): void {}

	$onDidReceiveMessage(_id: number, _message: string): void {}

	async $getTokenFromServerMetadata(
		_id: number,
		_authDetails: IMcpAuthenticationDetails,
		_options?: IMcpAuthenticationOptions
	): Promise<string | undefined> {
		return undefined;
	}

	async $getTokenForProviderId(
		_id: number,
		_providerId: string,
		_scopes: string[],
		_options?: IMcpAuthenticationOptions
	): Promise<string | undefined> {
		return undefined;
	}

	$logMcpAuthSetup(_data: IAuthMetadataSource): void {}

	async $startMcpGateway(
		_chatSessionResource?: UriComponents
	): Promise<{ servers: { label: string; address: UriComponents }[]; gatewayId: string } | undefined> {
		return undefined;
	}

	$disposeMcpGateway(_gatewayId: string): void {}
}
