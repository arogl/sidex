import { describe, expect, test } from 'bun:test';
import { panelRect, TITLE_BAR_HEIGHT } from '../settings/settingsPanelLayout.js';

describe('panelRect', () => {
	test('maximized fills the window below the title bar', () => {
		expect(panelRect(1600, 900, true)).toEqual({
			width: 1600,
			height: 900 - TITLE_BAR_HEIGHT,
			left: 0,
			top: TITLE_BAR_HEIGHT
		});
	});

	test('never reaches into the title bar, in either state', () => {
		for (const maximized of [true, false]) {
			for (const [w, h] of [
				[800, 500],
				[1600, 900],
				[3840, 2160]
			]) {
				expect(panelRect(w, h, maximized).top).toBeGreaterThanOrEqual(TITLE_BAR_HEIGHT);
			}
		}
	});

	test('restored is centred, at most 1400 wide and 900 tall', () => {
		const r = panelRect(3840, 2160, false);
		expect(r.width).toBe(1400);
		expect(r.height).toBe(900);
		expect(r.left).toBe((3840 - 1400) / 2);
		expect(panelRect(1000, 700, false).width).toBe(800);
	});

	test('a window shorter than the title bar gives a panel of no height, not a negative one', () => {
		expect(panelRect(500, 10, true).height).toBe(0);
	});
});
