/*---------------------------------------------------------------------------------------------
 *  SideX stand-in: the real inline chat (contrib/inlineChat) is not ported. These context keys
 *  exist so the notebook commands that reference them compile; none is ever set, so the
 *  `!CTX_INLINE_CHAT_FOCUSED` conditions are always true. Replace with the real file when
 *  inline chat is ported (delete this one in the same PR).
 *--------------------------------------------------------------------------------------------*/

import { RawContextKey } from '@sidex/platform/contextkey/common/contextkey.js';

export const INLINE_CHAT_ID = 'editor.contrib.inlineChatController';
export const CTX_INLINE_CHAT_FOCUSED = new RawContextKey<boolean>('inlineChatFocused', false);
export const CTX_INLINE_CHAT_VISIBLE = new RawContextKey<boolean>('inlineChatVisible', false);
export const CTX_INLINE_CHAT_REQUEST_IN_PROGRESS = new RawContextKey<boolean>('inlineChatRequestInProgress', false);
