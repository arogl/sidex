/*---------------------------------------------------------------------------------------------
 *  SideX — how the native git provider names a file revision.
 *--------------------------------------------------------------------------------------------*/

/** Query of a `git-original` URI that reads the file as staged. No query reads the same content. */
export const GIT_INDEX_REF = ':0';

/**
 * The `<ref>:<path>` argument for `git show`, for a path relative to the opened folder.
 * No ref means the index. Commit ids are used with repository-root paths.
 */
export function gitRevisionSpec(ref: string | undefined, path: string): string {
	if (!ref) {
		return `:0:./${path}`;
	}
	return ref === 'HEAD' || ref.startsWith(':') ? `${ref}:./${path}` : `${ref}:${path}`;
}

/** Whether what a `git-original` query reads can change while the workbench is open. */
export function isMovingGitRef(ref: string): boolean {
	return ref === '' || ref === 'HEAD' || ref === GIT_INDEX_REF;
}

export interface GitDiffSides {
	/** Query of the left-hand `git-original` URI, or undefined when there is no left side. */
	readonly original: string | undefined;
	/** Where the right-hand side comes from, or undefined when the file is gone. */
	readonly modified: 'index' | 'workingTree' | undefined;
}

/** Staged changes compare HEAD with the index; other changes compare the index with the file. */
export function gitDiffSides(status: string, staged: boolean): GitDiffSides {
	return {
		original: status === 'untracked' || status === 'added' ? undefined : staged ? 'HEAD' : '',
		modified: status === 'deleted' ? undefined : staged ? 'index' : 'workingTree'
	};
}
