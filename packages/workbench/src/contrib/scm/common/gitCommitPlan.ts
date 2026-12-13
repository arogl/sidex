/*---------------------------------------------------------------------------------------------
 *  SideX — what the native git Commit action should do with the current changes.
 *--------------------------------------------------------------------------------------------*/

export type GitCommitPlan = 'commit' | 'confirmStageAll' | 'conflicts' | 'noChanges' | 'needsMessage';

/**
 * @param merging whether a merge is in progress, which can be committed with nothing staged
 */
export function planGitCommit(
	changes: readonly { readonly status: string; readonly staged: boolean }[],
	merging: boolean,
	message: string
): GitCommitPlan {
	// Staging everything here would commit the conflict markers.
	if (changes.some(change => change.status === 'conflicted' || change.status === 'conflict')) {
		return 'conflicts';
	}
	if (!merging && !changes.length) {
		return 'noChanges';
	}
	if (!message.trim()) {
		return 'needsMessage';
	}
	return merging || changes.some(change => change.staged) ? 'commit' : 'confirmStageAll';
}
