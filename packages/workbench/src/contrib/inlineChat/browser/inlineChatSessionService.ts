/*---------------------------------------------------------------------------------------------
 *  SideX stand-in for the real IInlineChatSessionService (inline chat is not ported). It never
 *  starts a session. Delete this file when inline chat is ported.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '@sidex/base/common/event.js';
import { URI } from '@sidex/base/common/uri.js';
import { ICodeEditor } from '@sidex/editor/browser/editorBrowser.js';
import { InstantiationType, registerSingleton } from '@sidex/platform/instantiation/common/extensions.js';
import { createDecorator } from '@sidex/platform/instantiation/common/instantiation.js';

export interface IInlineChatSessionService {
	readonly _serviceBrand: undefined;
	readonly onWillStartSession: Event<ICodeEditor>;
	readonly onDidChangeSessions: Event<this>;
	/** Always undefined here: the stand-in never starts a session. */
	getSessionByTextModel(uri: URI): undefined;
}

export const IInlineChatSessionService = createDecorator<IInlineChatSessionService>('IInlineChatSessionService');

class NullInlineChatSessionService implements IInlineChatSessionService {
	declare readonly _serviceBrand: undefined;
	readonly onWillStartSession = Event.None;
	readonly onDidChangeSessions = Event.None;

	getSessionByTextModel(_uri: URI): undefined {
		return undefined;
	}
}

registerSingleton(IInlineChatSessionService, NullInlineChatSessionService, InstantiationType.Delayed);
