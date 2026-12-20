/*---------------------------------------------------------------------------------------------
 *  Reading saved values for the Tools & MCPs settings screen.
 *--------------------------------------------------------------------------------------------*/

/** The setting key and the event the settings screen fires when the user changes it. */
export const AUTO_RUN_SETTING_KEY = 'tools.autoRunMode';
export const AUTO_RUN_CHANGED_EVENT = 'sidex-auto-run-mode-changed';

/** No sandbox exists yet, so none is offered. A mode saved earlier that is not listed here reads as the default. */
export const AUTO_RUN_MODES = ['Ask for approval', 'Run Everything (Unsandboxed)'] as const;
export const DEFAULT_AUTO_RUN_MODE = AUTO_RUN_MODES[0];

/** What the chat server is told: only "Run Everything" stops it asking before risky tools. */
export function permissionModeFor(saved: unknown): 'default' | 'auto_all' {
	return readSavedChoice(saved, AUTO_RUN_MODES, DEFAULT_AUTO_RUN_MODE) === 'Run Everything (Unsandboxed)'
		? 'auto_all'
		: 'default';
}

/** The saved choice if it is one of `options`, otherwise `fallback`. */
export function readSavedChoice(saved: unknown, options: readonly string[], fallback: string): string {
	return typeof saved === 'string' && options.includes(saved) ? saved : fallback;
}

/** The saved flag if it is a boolean, otherwise `fallback`. */
export function readSavedFlag(saved: unknown, fallback: boolean): boolean {
	return typeof saved === 'boolean' ? saved : fallback;
}
