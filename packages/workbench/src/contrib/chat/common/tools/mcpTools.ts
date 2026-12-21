/*---------------------------------------------------------------------------------------------
 *  Pure helpers for exposing MCP servers as chat tools: reading VS Code's `mcp.json`, naming tools and
 *  turning a tool result into text. The desktop side (`mcp_*` commands) owns the processes and JSON-RPC.
 *--------------------------------------------------------------------------------------------*/

import { type ParseError, parse } from '@sidex/base/common/json.js';
import { fillInputs, type IMcpInput, inputIdsIn, parseInputDefinitions, usesSecrets } from './mcpInputs.js';

export interface IMcpStdioServer {
	readonly name: string;
	readonly command: string;
	readonly args: readonly string[];
	readonly env: Readonly<Record<string, string>>;
	/** The `inputs` this server refers to as `${input:id}`; the user is asked for them before it starts. */
	readonly inputs?: readonly IMcpInput[];
}

/** A server reached over the network: `http` is Streamable HTTP, `sse` the older HTTP+SSE transport. */
export interface IMcpRemoteServer {
	readonly name: string;
	readonly type: 'http' | 'sse';
	readonly url: string;
	/** Sent with every request, typically `Authorization`. */
	readonly headers: Readonly<Record<string, string>>;
	readonly inputs?: readonly IMcpInput[];
}

export type IMcpServer = IMcpStdioServer | IMcpRemoteServer;

export function isRemoteServer(server: IMcpServer): server is IMcpRemoteServer {
	return 'url' in server;
}

export interface IMcpConfigResult {
	readonly servers: IMcpServer[];
	/** Things worth telling the user: invalid JSON, unsupported transports, malformed entries. */
	readonly problems: string[];
}

export interface IMcpToolInfo {
	readonly server: string;
	readonly name: string;
	readonly description: string;
	readonly inputSchema: unknown;
}

export interface IMcpToolContent {
	readonly type: string;
	readonly text?: string | null;
	readonly data?: string | null;
	readonly mimeType?: string | null;
}

export interface IMcpToolResult {
	readonly content: readonly IMcpToolContent[];
	readonly isError: boolean;
}

function substitute(value: string, workspaceFolder: string | undefined): string {
	return workspaceFolder ? value.replace(/\$\{workspace(?:Folder|Root)\}/g, workspaceFolder) : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads the servers of a `mcp.json` (VS Code's `servers` key, or the `mcpServers` key other clients use).
 * A server with a `url` is `http` unless it says `sse`; one with a `command` is stdio. Entries that cannot be used
 * (an unknown transport, no command or url, `${input:...}` variables) are reported as problems and skipped.
 */
export function parseMcpConfig(text: string, workspaceFolder?: string): IMcpConfigResult {
	const servers: IMcpServer[] = [];
	const problems: string[] = [];
	if (!text.trim()) {
		return { servers, problems };
	}
	const errors: ParseError[] = [];
	const root = parse(text, errors, { allowTrailingComma: true, allowEmptyContent: true });
	if (errors.length > 0 || !isRecord(root)) {
		problems.push('mcp.json is not valid JSON.');
		return { servers, problems };
	}
	const definitions = parseInputDefinitions(root['inputs'], problems);
	const table = isRecord(root['servers']) ? root['servers'] : isRecord(root['mcpServers']) ? root['mcpServers'] : {};
	for (const [name, raw] of Object.entries(table)) {
		if (!isRecord(raw)) {
			problems.push(`Server '${name}' is not an object.`);
			continue;
		}
		const declared = typeof raw['type'] === 'string' ? raw['type'] : typeof raw['url'] === 'string' ? 'http' : 'stdio';
		const type = declared === 'streamable-http' || declared === 'streamableHttp' ? 'http' : declared;
		if (type === 'http' || type === 'sse') {
			const remote = parseRemote(name, type, raw, workspaceFolder, problems);
			const complete = remote && withInputs(remote, definitions, problems);
			if (complete) {
				servers.push(complete);
			}
			continue;
		}
		if (type !== 'stdio') {
			problems.push(`Server '${name}' uses the unknown transport '${type}'; use stdio, http or sse.`);
			continue;
		}
		if (typeof raw['command'] !== 'string' || !raw['command'].trim()) {
			problems.push(`Server '${name}' has no command.`);
			continue;
		}
		const args = Array.isArray(raw['args'])
			? raw['args'].filter((a): a is string => typeof a === 'string').map(a => substitute(a, workspaceFolder))
			: [];
		const env: Record<string, string> = {};
		if (isRecord(raw['env'])) {
			for (const [key, value] of Object.entries(raw['env'])) {
				if (typeof value === 'string') {
					env[key] = substitute(value, workspaceFolder);
				}
			}
		}
		const complete = withInputs(
			{ name, command: substitute(raw['command'], workspaceFolder), args, env },
			definitions,
			problems
		);
		if (complete) {
			servers.push(complete);
		}
	}
	return { servers, problems };
}

function parseRemote(
	name: string,
	type: 'http' | 'sse',
	raw: Record<string, unknown>,
	workspaceFolder: string | undefined,
	problems: string[]
): IMcpRemoteServer | undefined {
	const url = typeof raw['url'] === 'string' ? substitute(raw['url'].trim(), workspaceFolder) : '';
	if (!/^https?:\/\/\S+$/i.test(url)) {
		problems.push(`Server '${name}' needs an http or https url.`);
		return undefined;
	}
	const headers: Record<string, string> = {};
	if (isRecord(raw['headers'])) {
		for (const [key, value] of Object.entries(raw['headers'])) {
			if (typeof value === 'string') {
				headers[key] = substitute(value, workspaceFolder);
			}
		}
	}
	return { name, type, url, headers };
}

/** The text a server is started with, where its `${input:...}` variables are found. */
function launchText(server: IMcpServer): string[] {
	return isRemoteServer(server)
		? [server.url, ...Object.values(server.headers)]
		: [server.command, ...server.args, ...Object.values(server.env)];
}

/** Attaches the inputs a server uses. A variable with no matching entry in `inputs` makes the server unusable. */
function withInputs<T extends IMcpServer>(
	server: T,
	definitions: ReadonlyMap<string, IMcpInput>,
	problems: string[]
): T | undefined {
	const used: IMcpInput[] = [];
	for (const id of inputIdsIn(launchText(server))) {
		const definition = definitions.get(id);
		if (!definition) {
			problems.push(`Server '${server.name}' uses \${input:${id}}, which 'inputs' does not define.`);
			return undefined;
		}
		used.push(definition);
	}
	return used.length > 0 ? { ...server, inputs: used } : server;
}

/** The server with the user's answers put in. */
export function fillServerInputs<T extends IMcpServer>(server: T, answers: ReadonlyMap<string, string>): T {
	const fill = (value: string) => fillInputs(value, answers);
	const fillAll = (table: Readonly<Record<string, string>>) =>
		Object.fromEntries(Object.entries(table).map(([key, value]) => [key, fill(value)]));
	if (isRemoteServer(server)) {
		return { ...server, url: fill(server.url), headers: fillAll(server.headers) };
	}
	return { ...server, command: fill(server.command), args: server.args.map(fill), env: fillAll(server.env) };
}

/** Later lists win, so pass user servers first and workspace servers second. */
export function mergeServers<T extends { readonly name: string }>(...lists: readonly (readonly T[])[]): T[] {
	const byName = new Map<string, T>();
	for (const list of lists) {
		for (const server of list) {
			byName.set(server.name, server);
		}
	}
	return [...byName.values()];
}

/** The names saved by an earlier run, tolerating anything unexpected in storage. */
export function parseStoredNames(raw: string | undefined): string[] {
	try {
		const value: unknown = raw ? JSON.parse(raw) : [];
		return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
	} catch {
		return [];
	}
}

/** The servers only a workspace asks for: one that is also in the user's file belongs to the user, not the workspace. */
export function workspaceOnlyNames(
	user: readonly { name: string }[],
	workspace: readonly { name: string }[]
): string[] {
	const owned = new Set(user.map(s => s.name));
	return [...new Set(workspace.map(s => s.name).filter(name => !owned.has(name)))];
}

/** Where each server comes from, by name: the user's `mcp.json`, a workspace `mcp.json`, or an extension (its id). */
export function serverOrigins(
	user: readonly { name: string }[],
	workspace: readonly { name: string }[],
	provided: ReadonlyMap<string, string>
): Map<string, string> {
	const origins = new Map<string, string>();
	for (const name of provided.keys()) {
		origins.set(name, `extension ${provided.get(name)}`);
	}
	for (const s of workspace) {
		origins.set(s.name, 'workspace mcp.json');
	}
	for (const s of user) {
		origins.set(s.name, 'mcp.json');
	}
	return origins;
}

/** The heading the tool picker shows a server's tools under: its name and where it comes from. */
export function serverGroupLabel(server: string, origin: string | undefined): string {
	return origin ? `${server} (${origin})` : server;
}

/** Servers an earlier run took from a workspace that the configuration no longer asks for. */
export function staleWorkspaceServers(previous: readonly string[], current: readonly { name: string }[]): string[] {
	const wanted = new Set(current.map(s => s.name));
	return previous.filter(name => !wanted.has(name));
}

/**
 * Which servers a load has to (re)connect. A server whose configuration is what this session applied last time is
 * left alone, whatever its state: restarting it would drop its running process, and a server the user switched off
 * in Settings should stay off. A new server, or one whose configuration changed, is connected.
 * `signature` is the configuration as it is handed to the desktop.
 */
export function planConnections(
	servers: readonly { name: string; signature: string }[],
	applied: ReadonlyMap<string, string>
): { connect: string[]; keep: string[] } {
	const connect: string[] = [];
	const keep: string[] = [];
	for (const { name, signature } of servers) {
		(applied.get(name) === signature ? keep : connect).push(name);
	}
	return { connect, keep };
}

/**
 * On Windows `npx`, `uvx` and similar are `.cmd` shims, which a process cannot start by name without a shell,
 * so they run through `cmd /c`. A path or an `.exe` is started directly.
 */
export function stdioInvocation(
	server: Pick<IMcpStdioServer, 'command' | 'args'>,
	isWindows: boolean
): { command: string; args: string[] } {
	const direct = !isWindows || /[\\/]/.test(server.command) || /\.(exe|com)$/i.test(server.command);
	return direct
		? { command: server.command, args: [...server.args] }
		: { command: 'cmd', args: ['/c', server.command, ...server.args] };
}

/** The server as the desktop `mcp_add_server` command takes it. */
export interface IDesktopMcpConfig {
	readonly name: string;
	readonly command: string;
	readonly args: string[];
	readonly env: Record<string, string>;
	readonly transport: 'stdio' | 'http' | 'sse';
	readonly url?: string;
	readonly headers?: Record<string, string>;
	/** False when the configuration holds a typed password: the desktop keeps it in memory and never saves it. */
	readonly persist?: boolean;
}

function persistFlag(server: IMcpServer): { persist?: false } {
	return usesSecrets(server.inputs) ? { persist: false } : {};
}

export function desktopMcpConfig(server: IMcpServer, isWindows: boolean): IDesktopMcpConfig {
	if (isRemoteServer(server)) {
		return {
			name: server.name,
			command: '',
			args: [],
			env: {},
			transport: server.type,
			url: server.url,
			headers: { ...server.headers },
			...persistFlag(server)
		};
	}
	const { command, args } = stdioInvocation(server, isWindows);
	return { name: server.name, command, args, env: { ...server.env }, transport: 'stdio', ...persistFlag(server) };
}

const MAX_TOOL_ID = 64;

function sanitize(part: string): string {
	return part.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'x';
}

/**
 * `mcp_<server>_<tool>`, limited to the characters and length model APIs accept. A clash with an id already
 * in `taken` gets a numeric suffix, so two servers can never shadow each other's tools.
 */
export function mcpToolId(server: string, tool: string, taken: ReadonlySet<string> = new Set()): string {
	const base = `mcp_${sanitize(server)}_${sanitize(tool)}`.slice(0, MAX_TOOL_ID);
	if (!taken.has(base)) {
		return base;
	}
	for (let i = 2; ; i++) {
		const suffix = `_${i}`;
		const candidate = base.slice(0, MAX_TOOL_ID - suffix.length) + suffix;
		if (!taken.has(candidate)) {
			return candidate;
		}
	}
}

/** Fired on `window` by the Plugins settings after it connects, disconnects, adds or removes a server. */
export const MCP_SERVERS_CHANGED_EVENT = 'sidex-mcp-servers-changed';

export interface IPlannedMcpTool {
	readonly id: string;
	readonly tool: IMcpToolInfo;
}

/**
 * The chat tools to register for the tools a desktop store lists, each with an id that clashes with neither
 * `taken` (ids other sources already use) nor another planned tool. With `liveServers`, tools of any other
 * server are left out. The desktop only lists the tools of connected servers, so listing is what keeps the
 * chat in step with a server being switched off or on.
 */
export function planToolRegistrations(
	tools: readonly IMcpToolInfo[],
	taken: ReadonlySet<string>,
	liveServers?: ReadonlySet<string>
): IPlannedMcpTool[] {
	const used = new Set(taken);
	const planned: IPlannedMcpTool[] = [];
	for (const tool of tools) {
		if (liveServers && !liveServers.has(tool.server)) {
			continue;
		}
		const id = mcpToolId(tool.server, tool.name, used);
		used.add(id);
		planned.push({ id, tool });
	}
	return planned;
}

/** MCP gives every tool an object schema; a missing or malformed one becomes "no parameters". */
export function mcpInputSchema(
	schema: unknown
): { type: 'object'; properties: Record<string, unknown> } & Record<string, unknown> {
	if (isRecord(schema) && schema['type'] === 'object') {
		return { ...schema, type: 'object', properties: isRecord(schema['properties']) ? schema['properties'] : {} };
	}
	return { type: 'object', properties: {} };
}

/** A part of a tool result: text, or an image as base64 (turned into bytes where the chat needs them). */
export type McpResultPart = { kind: 'text'; value: string } | { kind: 'image'; mimeType: string; base64: string };

/**
 * The parts the model and the chat get. Text parts and embedded text stay text, images are kept as
 * images, and other binary parts (audio, blobs) become a short placeholder. Text is joined into a single
 * part so a result of only text looks as it always has.
 */
export function mcpResultParts(result: IMcpToolResult): McpResultPart[] {
	const parts: McpResultPart[] = [];
	const text: string[] = [];
	const flush = () => {
		const value = text.join('\n').trim();
		text.length = 0;
		if (value) {
			parts.push({ kind: 'text', value });
		}
	};
	for (const part of result.content) {
		if (part.type === 'image' && typeof part.data === 'string' && part.data && part.mimeType?.startsWith('image/')) {
			flush();
			parts.push({ kind: 'image', mimeType: part.mimeType, base64: part.data });
		} else {
			text.push(formatMcpPart(part));
		}
	}
	flush();
	if (parts.length === 0) {
		parts.push({
			kind: 'text',
			value: result.isError ? 'The tool reported an error with no details.' : 'The tool returned no output.'
		});
	}
	return parts;
}

function formatMcpPart(part: IMcpToolResult['content'][number]): string {
	if (typeof part.text === 'string' && part.type !== 'image') {
		return part.text;
	}
	const mime = part.mimeType ? ` (${part.mimeType})` : '';
	return `[${part.type} content${mime} not shown]`;
}

/** The text the model sees when it cannot be given images: text parts as they are, anything else as a placeholder. */
export function formatMcpResult(result: IMcpToolResult): string {
	const text = result.content.map(formatMcpPart).join('\n').trim();
	return text || (result.isError ? 'The tool reported an error with no details.' : 'The tool returned no output.');
}
