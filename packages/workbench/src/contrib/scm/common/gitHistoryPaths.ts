/*---------------------------------------------------------------------------------------------
 *  SideX — paths of the files changed by a commit, for the native git history.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '@sidex/base/common/uri.js';
import type { ISCMHistoryItemChange } from './history.js';

/** `git diff-tree` arguments for a commit's files. The first commit has no parent to compare with. */
export function diffTreeArgs(historyItemId: string, parentRef: string | undefined): string[] {
	const args = ['diff-tree', '--no-commit-id', '-r', '--name-status'];
	return parentRef ? [...args, parentRef, historyItemId] : [...args, '--root', historyItemId];
}

/**
 * Maps `git diff-tree` output to history item changes. Its paths are relative to the
 * repository root, while the opened folder may be below it.
 *
 * @param cdup output of `git rev-parse --show-cdup` in the opened folder ('' at the root)
 */
export function toHistoryItemChanges(
	diffTreeOutput: string,
	folderUri: URI,
	cdup: string,
	originalScheme: string,
	parentRef: string | undefined,
	historyItemId: string
): ISCMHistoryItemChange[] {
	return diffTreeOutput
		.split('\n')
		.filter(line => line.trim())
		.map(line => {
			const parts = line.split('\t');
			const repoPath = parts[parts.length - 1].trim();
			// `<ref>:<path>` is resolved from the repository root, so these keep the git path.
			const revisionUri = URI.from({ scheme: originalScheme, path: `/${repoPath}` });
			return {
				uri: URI.joinPath(folderUri, cdup.trim(), repoPath),
				originalUri: parentRef ? revisionUri.with({ query: parentRef }) : undefined,
				modifiedUri: revisionUri.with({ query: historyItemId })
			};
		});
}
