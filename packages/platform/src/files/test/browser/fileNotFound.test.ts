import { describe, expect, test } from 'bun:test';
import { isNotFoundMessage } from '../../browser/fileNotFound.js';

describe('isNotFoundMessage', () => {
	test('recognises a missing file on every platform', () => {
		for (const message of [
			'No such file or directory (os error 2)',
			'ENOENT: no such file or directory',
			'File not found: /tmp/a',
			'I/O error at c:\\Users\\a\\mcp.json: The system cannot find the file specified. (os error 2)',
			'The system cannot find the path specified. (os error 3)'
		]) {
			expect(isNotFoundMessage(message)).toBe(true);
		}
	});

	test('does not hide other failures', () => {
		for (const message of [
			'Permission denied (os error 13)',
			'The process cannot access the file because it is being used by another process. (os error 32)',
			'Is a directory (os error 21)'
		]) {
			expect(isNotFoundMessage(message)).toBe(false);
		}
	});
});
