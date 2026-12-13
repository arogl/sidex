import { describe, expect, test } from 'bun:test';
import { gitDiffSides, gitRevisionSpec } from '../../common/gitRevisionSpec.js';

describe('gitRevisionSpec', () => {
	test('the index, HEAD and merge stages are relative to the opened folder', () => {
		expect(gitRevisionSpec(undefined, 'a.txt')).toBe(':0:./a.txt');
		expect(gitRevisionSpec('HEAD', 'a.txt')).toBe('HEAD:./a.txt');
		expect(gitRevisionSpec(':2', 'a.txt')).toBe(':2:./a.txt');
		expect(gitRevisionSpec(':3', '../top.txt')).toBe(':3:./../top.txt');
	});

	test('commit paths are relative to the repository root', () => {
		expect(gitRevisionSpec('abc123', 'Video/a.txt')).toBe('abc123:Video/a.txt');
	});
});

describe('gitDiffSides', () => {
	test('unstaged changes compare the index with the file', () => {
		expect(gitDiffSides('modified', false)).toEqual({ original: '', modified: 'workingTree' });
		expect(gitDiffSides('untracked', false)).toEqual({ original: undefined, modified: 'workingTree' });
		expect(gitDiffSides('deleted', false)).toEqual({ original: '', modified: undefined });
	});

	test('staged changes compare HEAD with the index', () => {
		expect(gitDiffSides('modified', true)).toEqual({ original: 'HEAD', modified: 'index' });
		expect(gitDiffSides('added', true)).toEqual({ original: undefined, modified: 'index' });
		expect(gitDiffSides('deleted', true)).toEqual({ original: 'HEAD', modified: undefined });
	});
});
