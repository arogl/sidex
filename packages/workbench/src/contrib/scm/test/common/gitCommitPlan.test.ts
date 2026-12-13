import { describe, expect, test } from 'bun:test';
import { planGitCommit } from '../../common/gitCommitPlan.js';

const unstaged = { status: 'modified', staged: false };
const staged = { status: 'modified', staged: true };

describe('planGitCommit', () => {
	test('commits what is staged', () => {
		expect(planGitCommit([staged, unstaged], false)).toBe('commit');
	});

	test('asks before staging everything', () => {
		expect(planGitCommit([unstaged, { status: 'untracked', staged: false }], false)).toBe('confirmStageAll');
	});

	test('reports when there is nothing to commit', () => {
		expect(planGitCommit([], false)).toBe('noChanges');
	});

	test('never stages over conflicts', () => {
		expect(planGitCommit([{ status: 'conflicted', staged: false }, staged], true)).toBe('conflicts');
	});

	test('concludes a merge with nothing staged', () => {
		expect(planGitCommit([], true)).toBe('commit');
	});
});
