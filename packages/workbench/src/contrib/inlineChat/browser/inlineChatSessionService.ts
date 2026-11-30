/*---------------------------------------------------------------------------------------------
 *  SideX stand-in for the real IInlineChatSessionService (inline chat is not ported). It never
 *  starts a session. Delete this file when inline chat is ported.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '@sidex/base/common/event.js';
import { ICodeEditor } from '@sidex/editor/browser/editorBrowser.js';
import { InstantiationType, registerSingleton } from '@sidex/platform/instantiation/common/extensions.js';
import { createDecorator } from '@sidex/platform/instantiation/common/instantiation.js';

export interface IInlineChatSessionService {
	readonly _serviceBrand: undefined;
	readonly onWillStartSession: Event<ICodeEditor>;
}

export const IInlineChatSessionService = createDecorator<IInlineChatSessionService>('IInlineChatSessionService');

class NullInlineChatSessionService implements IInlineChatSessionService {
	declare readonly _serviceBrand: undefined;
	readonly onWillStartSession = Event.None;
}

registerSingleton(IInlineChatSessionService, NullInlineChatSessionService, InstantiationType.Delayed);
