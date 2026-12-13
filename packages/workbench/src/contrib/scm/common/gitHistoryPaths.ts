/*---------------------------------------------------------------------------------------------
 *  SideX — paths of the files changed by a commit, for the native git history.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '@sidex/base/common/uri.js';
import type { ISCMHistoryItemChange } from './history.js';

/**
 * `git diff-tree` arguments for a commit's files. `-z` keeps non-ASCII names unquoted.
 * The first commit has no parent to compare with.
 */
export function diffTreeArgs(historyItemId: string, parentRef: string | undefined): string[] {
	const args = ['diff-tree', '--no-commit-id', '-r', '--name-status', '-z'];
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
	// With `-z` the output is `status NUL path NUL` for each file.
	return diffTreeOutput
		.split('\0')
		.filter((_field, index) => index % 2 === 1)
		.map(repoPath => {
			// `<ref>:<path>` is resolved from the repository root, so these keep the git path.
			const revisionUri = URI.from({ scheme: originalScheme, path: `/${repoPath}` });
			return {
				uri: URI.joinPath(folderUri, cdup.trim(), repoPath),
				originalUri: parentRef ? revisionUri.with({ query: parentRef }) : undefined,
				modifiedUri: revisionUri.with({ query: historyItemId })
			};
		});
}
