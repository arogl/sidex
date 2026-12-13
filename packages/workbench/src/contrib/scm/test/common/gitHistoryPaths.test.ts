import { describe, expect, test } from 'bun:test';
import { URI } from '@sidex/base/common/uri.js';
import { diffTreeArgs, toHistoryItemChanges } from '../../common/gitHistoryPaths.js';

const output = 'M\0Video/a.txt\0M\0top.txt\0';

describe('toHistoryItemChanges', () => {
	test('opened at the repository root', () => {
		const [change] = toHistoryItemChanges(output, URI.file('/repo'), '\n', 'git-original', 'p', 'c');
		expect(change.uri.path).toBe('/repo/Video/a.txt');
		expect(change.originalUri?.path).toBe('/Video/a.txt');
		expect(change.originalUri?.query).toBe('p');
		expect(change.modifiedUri?.path).toBe('/Video/a.txt');
		expect(change.modifiedUri?.query).toBe('c');
	});

	test('opened at a subfolder', () => {
		const changes = toHistoryItemChanges(output, URI.file('/repo/Video'), '../\n', 'git-original', 'p', 'c');
		expect(changes.map(change => change.uri.path)).toEqual(['/repo/Video/a.txt', '/repo/top.txt']);
		expect(changes.map(change => change.originalUri?.path)).toEqual(['/Video/a.txt', '/top.txt']);
	});

	test('the first commit has no original side', () => {
		expect(diffTreeArgs('c', undefined)).toContain('--root');
		expect(diffTreeArgs('c', 'p').slice(-2)).toEqual(['p', 'c']);
		const [change] = toHistoryItemChanges('A\0top.txt\0', URI.file('/repo'), '', 'git-original', undefined, 'c');
		expect(change.originalUri).toBeUndefined();
		expect(change.modifiedUri?.query).toBe('c');
	});

	test('keeps names git would otherwise quote', () => {
		const changes = toHistoryItemChanges(
			'A\0é.txt\0M\0 spaced name\t.txt\0',
			URI.file('/repo'),
			'',
			'git-original',
			'p',
			'c'
		);
		expect(changes.map(change => change.originalUri?.path)).toEqual(['/é.txt', '/ spaced name\t.txt']);
	});
});
