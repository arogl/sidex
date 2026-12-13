import { describe, expect, test } from 'bun:test';
import { gitRevisionSpec } from '../../common/gitRevisionSpec.js';

describe('gitRevisionSpec', () => {
	test('HEAD and merge stages are relative to the opened folder', () => {
		expect(gitRevisionSpec(undefined, 'a.txt')).toBe('HEAD:./a.txt');
		expect(gitRevisionSpec(':2', 'a.txt')).toBe(':2:./a.txt');
		expect(gitRevisionSpec(':3', '../top.txt')).toBe(':3:./../top.txt');
	});

	test('commit paths are relative to the repository root', () => {
		expect(gitRevisionSpec('abc123', 'Video/a.txt')).toBe('abc123:Video/a.txt');
	});
});
