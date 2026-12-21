/** The `inputs` of a `mcp.json`: values the user is asked for when a server starts, used as `${input:id}`. */
export interface IMcpInput {
	readonly id: string;
	readonly type: 'promptString' | 'pickString';
	readonly description: string;
	/** Hide what is typed (an API key). */
	readonly password: boolean;
	/** The choices of a `pickString`. */
	readonly options: readonly string[];
	readonly default?: string;
}

const INPUT_VARIABLE = /\$\{input:([^}\s]+)\}/g;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads the `inputs` array; entries that cannot be used are reported and left out. */
export function parseInputDefinitions(raw: unknown, problems: string[]): Map<string, IMcpInput> {
	const found = new Map<string, IMcpInput>();
	if (raw === undefined) {
		return found;
	}
	if (!Array.isArray(raw)) {
		problems.push("'inputs' must be an array.");
		return found;
	}
	for (const entry of raw) {
		if (!isRecord(entry) || typeof entry['id'] !== 'string' || !entry['id']) {
			problems.push("An entry of 'inputs' has no id.");
			continue;
		}
		const id = entry['id'];
		const type = entry['type'];
		if (type !== 'promptString' && type !== 'pickString') {
			problems.push(`Input '${id}' has the type '${String(type)}'; use promptString or pickString.`);
			continue;
		}
		const options = Array.isArray(entry['options'])
			? entry['options'].filter((o): o is string => typeof o === 'string')
			: [];
		if (type === 'pickString' && options.length === 0) {
			problems.push(`Input '${id}' is a pickString without options.`);
			continue;
		}
		found.set(id, {
			id,
			type,
			description: typeof entry['description'] === 'string' ? entry['description'] : id,
			password: entry['password'] === true,
			options,
			default: typeof entry['default'] === 'string' ? entry['default'] : undefined
		});
	}
	return found;
}

/** The ids of the `${input:...}` variables in these strings, in order of first use. */
export function inputIdsIn(values: readonly string[]): string[] {
	const ids = new Set<string>();
	for (const value of values) {
		for (const match of value.matchAll(INPUT_VARIABLE)) {
			ids.add(match[1]);
		}
	}
	return [...ids];
}

/** Replaces each `${input:id}` that has an answer; any other text is left as it is. */
export function fillInputs(value: string, answers: ReadonlyMap<string, string>): string {
	return value.replace(INPUT_VARIABLE, (whole, id: string) => answers.get(id) ?? whole);
}

/** Where a password the user typed for a server's input is kept in secret storage. */
export function savedInputKey(server: string, inputId: string): string {
	return `sidex.mcp.input|${server}|${inputId}`;
}

/** Whether any of the inputs is a password, so the server's configuration must not be written to disk. */
export function usesSecrets(inputs: readonly IMcpInput[] | undefined): boolean {
	return !!inputs?.some(input => input.password);
}

/** The key names stored beside the secrets, as JSON, so they can all be found and cleared again. */
export function parseSavedKeys(raw: string | undefined): string[] {
	try {
		const value: unknown = raw ? JSON.parse(raw) : [];
		return Array.isArray(value) ? value.filter((k): k is string => typeof k === 'string') : [];
	} catch {
		return [];
	}
}
