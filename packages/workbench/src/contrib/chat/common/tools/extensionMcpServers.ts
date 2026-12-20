/*---------------------------------------------------------------------------------------------
 *  Pure helpers for the MCP servers that extensions provide (`vscode.lm.registerMcpServerDefinitionProvider`):
 *  turning the definition an extension hands over into the server the desktop MCP client runs, and naming it.
 *  The desktop side (`mcp_*` commands) owns the processes and the protocol, as it does for `mcp.json`.
 *--------------------------------------------------------------------------------------------*/

import type { McpServerLaunch } from '../../../mcp/common/mcpTypes.js';
import type { IMcpServer } from './mcpTools.js';

// McpServerTransportType, written out so this module does not pull the whole MCP type module in at run time.
const TRANSPORT_STDIO = 1;
const TRANSPORT_HTTP = 2;

/** A server an extension provides, with the launch already resolved (variables filled in). */
export interface IExtensionMcpServer {
	readonly extensionId: string;
	/** The collection the extension registered it in. */
	readonly collectionId: string;
	readonly label: string;
	readonly launch: McpServerLaunch.Serialized;
	/**
	 * Fills in what the extension leaves to the moment the server starts (its own `resolveMcpServerDefinition`,
	 * `${...}` variables). It can ask the user for input, so it only runs once the server is allowed.
	 */
	readonly prepare?: () => Promise<McpServerLaunch.Serialized>;
}

export interface IConvertedLaunch {
	/** The server to run, or undefined when SideX cannot run it. */
	readonly server?: IMcpServer;
	/** Things worth telling the user: what was left out, or why the server was skipped. */
	readonly problems: string[];
}

/**
 * The server for a launch, under `name`. A launch SideX cannot run is returned as a problem instead of being
 * started half-configured: one that signs in with OAuth (not supported yet) or a stdio server whose working
 * directory or environment file would be ignored.
 */
export function convertLaunch(name: string, launch: McpServerLaunch.Serialized): IConvertedLaunch {
	const problems: string[] = [];
	if (launch.type === TRANSPORT_HTTP) {
		if (launch.oauth || launch.authentication) {
			problems.push(`Server '${name}' signs in with OAuth, which SideX does not support yet.`);
			return { problems };
		}
		const uri = launch.uri;
		const url = `${uri.scheme}://${uri.authority}${uri.path || ''}${uri.query ? `?${uri.query}` : ''}`;
		if (!/^https?:\/\/\S+$/i.test(url) || !uri.authority) {
			problems.push(`Server '${name}' needs an http or https url.`);
			return { problems };
		}
		const headers: Record<string, string> = {};
		for (const [key, value] of launch.headers) {
			headers[key] = value;
		}
		return { server: { name, type: launch.transport === 'sse' ? 'sse' : 'http', url, headers }, problems };
	}
	if (launch.type === TRANSPORT_STDIO) {
		if (!launch.command.trim()) {
			problems.push(`Server '${name}' has no command.`);
			return { problems };
		}
		if (launch.cwd) {
			problems.push(`Server '${name}' sets a working directory, which SideX does not support yet.`);
			return { problems };
		}
		if (launch.envFile) {
			problems.push(`Server '${name}' reads an environment file, which SideX does not support yet.`);
			return { problems };
		}
		const env: Record<string, string> = {};
		for (const [key, value] of Object.entries(launch.env)) {
			if (value !== null && value !== undefined) {
				env[key] = String(value);
			}
		}
		return { server: { name, command: launch.command, args: [...launch.args], env }, problems };
	}
	problems.push(`Server '${name}' uses an unknown transport.`);
	return { problems };
}

export interface IPlannedExtensionServers {
	/** What to run, each with the extension server it came from. */
	readonly planned: { readonly server: IMcpServer; readonly source: IExtensionMcpServer }[];
	readonly problems: string[];
}

/**
 * Names and converts the extension servers. A name an `mcp.json` already uses belongs to the file, so the
 * extension's server is left out. Two extensions using the same label are told apart by the extension id.
 */
export function planExtensionServers(
	entries: readonly IExtensionMcpServer[],
	reservedNames: ReadonlySet<string>
): IPlannedExtensionServers {
	const planned: { server: IMcpServer; source: IExtensionMcpServer }[] = [];
	const problems: string[] = [];
	const taken = new Set<string>(reservedNames);
	for (const source of entries) {
		if (reservedNames.has(source.label)) {
			problems.push(`The extension ${source.extensionId} provides '${source.label}', which mcp.json already defines.`);
			continue;
		}
		const name = uniqueName(source, taken);
		const { server, problems: own } = convertLaunch(name, source.launch);
		problems.push(...own.map(p => `${source.extensionId}: ${p}`));
		if (server) {
			taken.add(name);
			planned.push({ server, source });
		}
	}
	return { planned, problems };
}

function uniqueName(source: IExtensionMcpServer, taken: ReadonlySet<string>): string {
	if (!taken.has(source.label)) {
		return source.label;
	}
	const qualified = `${source.label} (${source.extensionId})`;
	if (!taken.has(qualified)) {
		return qualified;
	}
	for (let i = 2; ; i++) {
		const candidate = `${qualified} ${i}`;
		if (!taken.has(candidate)) {
			return candidate;
		}
	}
}

/** What is remembered when the user allows an extension's server to run. */
export function trustKey(extensionId: string, collectionId: string, label: string): string {
	return `${extensionId.toLowerCase()}|${collectionId}|${label}`;
}

/** `trusted` without the answers for extensions that are no longer installed. */
export function keepInstalledTrust(trusted: Iterable<string>, installedIds: Iterable<string>): string[] {
	const installed = new Set([...installedIds].map(id => id.toLowerCase()));
	return [...trusted].filter(key => installed.has(key.slice(0, Math.max(0, key.indexOf('|')))));
}

/**
 * Whether two lists describe the same servers. `prepare` is a new function each time an extension re-publishes, so
 * only the data is compared. Publishing the same servers again must not reload the MCP tools: registering a tool
 * changes a context key, which makes the extensions' collections get published again.
 */
export function sameServers(a: readonly IExtensionMcpServer[], b: readonly IExtensionMcpServer[]): boolean {
	return (
		a.length === b.length &&
		a.every((x, i) => {
			const y = b[i];
			return (
				x.extensionId === y.extensionId &&
				x.collectionId === y.collectionId &&
				x.label === y.label &&
				JSON.stringify(x.launch) === JSON.stringify(y.launch)
			);
		})
	);
}

/** `trusted` without anything the extension was allowed to run, so a reinstall is asked about again. */
export function forgetExtensionTrust(trusted: Iterable<string>, extensionId: string): string[] {
	const prefix = `${extensionId.toLowerCase()}|`;
	return [...trusted].filter(key => !key.startsWith(prefix));
}

/** The command or address shown in the question, so the user sees what would run. */
export function describeLaunch(server: IMcpServer): string {
	return 'url' in server ? server.url : [server.command, ...server.args].join(' ');
}
