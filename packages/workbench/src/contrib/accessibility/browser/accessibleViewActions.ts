/*---------------------------------------------------------------------------------------------
 *  SideX
 *  Minimal stubs for accessibility commands. The real VS Code implementations
 *  are `MultiCommand` instances exposing `addImplementation`, which is called
 *  by terminal / editor accessibility contributions during startup. Since our
 *  accessible-view flows are handled by the workbench itself, these only need
 *  to accept implementations without registering anything.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '@sidex/base/common/lifecycle.js';

type AccessibleViewImplementation = (...args: unknown[]) => boolean | void | Promise<void>;

class NoopMultiCommand {
	constructor(readonly id: string) {}

	private readonly implementations: Array<[number, string, AccessibleViewImplementation]> = [];

	addImplementation(
		priority: number,
		name: string,
		implementation: AccessibleViewImplementation,
		_when?: unknown
	): IDisposable {
		this.implementations.push([priority, name, implementation]);
		return {
			dispose: () => {
				const idx = this.implementations.findIndex(([, , fn]) => fn === implementation);
				if (idx !== -1) {
					this.implementations.splice(idx, 1);
				}
			}
		};
	}
}

export const AccessibilityHelpAction = new NoopMultiCommand('editor.action.accessibilityHelp');
export const AccessibleViewAction = new NoopMultiCommand('editor.action.accessibleView');
