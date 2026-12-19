/*---------------------------------------------------------------------------------------------
 *  Reading saved values for the Tools & MCPs settings screen.
 *--------------------------------------------------------------------------------------------*/

export const AUTO_RUN_MODES = ['Run Everything (Unsandboxed)', 'Ask for approval', 'Sandboxed'] as const;

/** The saved choice if it is one of `options`, otherwise `fallback`. */
export function readSavedChoice(saved: unknown, options: readonly string[], fallback: string): string {
	return typeof saved === 'string' && options.includes(saved) ? saved : fallback;
}

/** The saved flag if it is a boolean, otherwise `fallback`. */
export function readSavedFlag(saved: unknown, fallback: boolean): boolean {
	return typeof saved === 'boolean' ? saved : fallback;
}
