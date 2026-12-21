/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Event } from '@sidex/base/common/event.js';
import { createDecorator } from '@sidex/platform/instantiation/common/instantiation.js';
import type { IExtensionMcpServer } from './extensionMcpServers.js';
import type { IMcpServer } from './mcpTools.js';

export const IExtensionMcpServersService = createDecorator<IExtensionMcpServersService>('sidexExtensionMcpServers');

export interface IResolvedExtensionMcpServers {
	/** The servers the user has allowed to run, named so they do not clash with each other or with `mcp.json`. */
	readonly servers: IMcpServer[];
	/** Which extension provides each of those servers, by server name. */
	readonly origins: ReadonlyMap<string, string>;
	readonly problems: string[];
}

/**
 * Holds the MCP servers extensions provide. `MainThreadMcp` fills it as extensions register and unregister
 * their collections, and the MCP tools contribution reads it when it connects servers.
 */
export interface IExtensionMcpServersService {
	readonly _serviceBrand: undefined;

	/** Fires when a collection was added, changed or removed. */
	readonly onDidChange: Event<void>;

	/** Replaces the servers of a collection. */
	set(collectionId: string, servers: readonly IExtensionMcpServer[]): void;

	/** Drops a collection. */
	delete(collectionId: string): void;

	/**
	 * Forgets every answer given for an extension that is not in `installedIds`. An extension can disappear
	 * without this service seeing it (removed while SideX was closed), and it must not stay allowed.
	 */
	forgetUninstalled(installedIds: Iterable<string>): void;

	/**
	 * The servers to run. A server that is not from a collection its extension marks as trusted needs the user's
	 * permission the first time, so this may show a question; a server the user refused is left out.
	 * `reservedNames` are the names `mcp.json` already uses, which stay with the file.
	 */
	resolve(reservedNames: ReadonlySet<string>): Promise<IResolvedExtensionMcpServers>;
}
