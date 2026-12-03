/*---------------------------------------------------------------------------------------------
 *  SideX stand-in for the real InlineChatController (inline chat is not ported). `get` always
 *  returns undefined, so notebook code that probes for an inline chat widget finds none.
 *  Delete this file when inline chat is ported.
 *--------------------------------------------------------------------------------------------*/

import { ICodeEditor } from '@sidex/editor/browser/editorBrowser.js';
import { Position } from '@sidex/editor/common/core/position.js';

export class InlineChatController {
	static get(_editor: ICodeEditor): InlineChatController | undefined {
		return undefined;
	}

	getWidgetPosition(): Position | undefined {
		return undefined;
	}

	acceptSession(): void {}

	focus(): void {}

	reveal(): void {}
}
