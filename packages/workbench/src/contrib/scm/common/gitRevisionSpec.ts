/*---------------------------------------------------------------------------------------------
 *  SideX — how the native git provider names a file revision.
 *--------------------------------------------------------------------------------------------*/

/**
 * The `<revision>:<path>` git reads for an original.
 *
 * git resolves such a path from the repository root unless it starts with `./`.
 * HEAD and the merge stages (`:1`, `:2`, `:3`) get paths relative to the opened
 * folder, which may be below the root. Commits get root-relative paths from the history.
 */
export function gitRevisionSpec(ref: string | undefined, path: string): string {
	if (!ref) {
		return `HEAD:./${path}`;
	}
	return ref.startsWith(':') ? `${ref}:./${path}` : `${ref}:${path}`;
}
