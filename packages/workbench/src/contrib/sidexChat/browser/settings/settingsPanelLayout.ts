/*---------------------------------------------------------------------------------------------
 *  Where the settings panel sits in the window.
 *--------------------------------------------------------------------------------------------*/

/** Height of the title bar, which holds the window's own minimize, maximize and close buttons. */
export const TITLE_BAR_HEIGHT = 30;

export interface IPanelRect {
	readonly width: number;
	readonly height: number;
	readonly left: number;
	readonly top: number;
}

/**
 * The panel's size and position for a window of `windowWidth` x `windowHeight`. Maximized fills the window below
 * the title bar: covering it would hide the window's buttons under the panel's own and send clicks to the wrong ones.
 */
export function panelRect(windowWidth: number, windowHeight: number, maximized: boolean): IPanelRect {
	const available = Math.max(0, windowHeight - TITLE_BAR_HEIGHT);
	if (maximized) {
		return { width: windowWidth, height: available, left: 0, top: TITLE_BAR_HEIGHT };
	}
	const width = Math.min(windowWidth * 0.8, 1400, windowWidth);
	const height = Math.min(available * 0.8, 900, available);
	return {
		width,
		height,
		left: (windowWidth - width) / 2,
		top: Math.max(TITLE_BAR_HEIGHT, (windowHeight - height) / 2)
	};
}
