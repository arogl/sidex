import { describe, expect, test } from 'bun:test';
import {
	AUTO_RUN_MODES,
	DEFAULT_AUTO_RUN_MODE,
	permissionModeFor,
	readSavedChoice,
	readSavedFlag
} from '../settings/sections/toolsSettingsValues.js';

describe('readSavedChoice', () => {
	test('returns a saved choice that is offered', () => {
		expect(readSavedChoice('Run Everything (Unsandboxed)', AUTO_RUN_MODES, AUTO_RUN_MODES[0])).toBe(
			'Run Everything (Unsandboxed)'
		);
		expect(readSavedChoice('Ask for approval', AUTO_RUN_MODES, AUTO_RUN_MODES[0])).toBe('Ask for approval');
	});

	test('falls back when nothing is saved or the value is unknown', () => {
		expect(readSavedChoice(null, AUTO_RUN_MODES, AUTO_RUN_MODES[0])).toBe(AUTO_RUN_MODES[0]);
		expect(readSavedChoice(undefined, AUTO_RUN_MODES, AUTO_RUN_MODES[0])).toBe(AUTO_RUN_MODES[0]);
		expect(readSavedChoice('Nope', AUTO_RUN_MODES, AUTO_RUN_MODES[0])).toBe(AUTO_RUN_MODES[0]);
		expect(readSavedChoice(3, AUTO_RUN_MODES, AUTO_RUN_MODES[0])).toBe(AUTO_RUN_MODES[0]);
	});
});

describe('readSavedFlag', () => {
	test('returns a saved boolean, including false', () => {
		expect(readSavedFlag(false, true)).toBe(false);
		expect(readSavedFlag(true, false)).toBe(true);
	});

	test('falls back when nothing usable is saved', () => {
		expect(readSavedFlag(null, true)).toBe(true);
		expect(readSavedFlag('false', true)).toBe(true);
	});
});

describe('permissionModeFor', () => {
	test('only Run Everything stops the chat from asking', () => {
		expect(permissionModeFor('Run Everything (Unsandboxed)')).toBe('auto_all');
		expect(permissionModeFor('Ask for approval')).toBe('default');
	});

	test('nothing saved, a damaged value or the removed Sandboxed mode all ask', () => {
		expect(DEFAULT_AUTO_RUN_MODE).toBe('Ask for approval');
		for (const saved of [null, undefined, 'Sandboxed', 7, {}]) {
			expect(permissionModeFor(saved)).toBe('default');
		}
	});
});
