/*---------------------------------------------------------------------------------------------
 *  SideX stand-in: chat editing is not ported. These keys exist so the notebook diff actions
 *  compile; neither is ever set. Replace with the upstream file when chat editing is ported.
 *--------------------------------------------------------------------------------------------*/

import { RawContextKey } from '@sidex/platform/contextkey/common/contextkey.js';

export const ctxHasEditorModification = new RawContextKey<boolean>('chat.hasEditorModifications', false);
export const ctxHasRequestInProgress = new RawContextKey<boolean>('chat.ctxHasRequestInProgress', false);
