import { describe, expect, test } from 'bun:test';
import { planGitCommit } from '../../common/gitCommitPlan.js';

const unstaged = { status: 'modified', staged: false };
const staged = { status: 'modified', staged: true };

describe('planGitCommit', () => {
	test('commits what is staged', () => {
		expect(planGitCommit([staged, unstaged], false, 'msg')).toBe('commit');
	});

	test('asks before staging everything', () => {
		expect(planGitCommit([unstaged, { status: 'untracked', staged: false }], false, 'msg')).toBe('confirmStageAll');
	});

	test('reports when there is nothing to commit', () => {
		expect(planGitCommit([], false, 'msg')).toBe('noChanges');
	});

	test('never stages over conflicts', () => {
		expect(planGitCommit([{ status: 'conflicted', staged: false }, staged], true, 'msg')).toBe('conflicts');
	});

	test('concludes a merge with nothing staged', () => {
		expect(planGitCommit([], true, 'msg')).toBe('commit');
	});

	test('asks for a message only when there is something to commit', () => {
		expect(planGitCommit([unstaged], false, ' ')).toBe('needsMessage');
		expect(planGitCommit([staged], false, '')).toBe('needsMessage');
		expect(planGitCommit([], false, '')).toBe('noChanges');
	});
});
