/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode } from '@sidex/base/common/keyCodes.js';
import * as nls from '@sidex/base/nls.js';
import { registerEditorAction } from '@sidex/editor/browser/editorExtensions.js';
import { EditorContextKeys } from '@sidex/editor/common/editorContextKeys.js';
import { MenuId } from '@sidex/platform/actions/common/actions.js';
import { ContextKeyExpr } from '@sidex/platform/contextkey/common/contextkey.js';
import { KeybindingWeight } from '@sidex/platform/keybinding/common/keybindingsRegistry.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { EmmetEditorAction } from '../emmetActions.js';

class ExpandAbbreviationAction extends EmmetEditorAction {
	constructor() {
		super({
			id: 'editor.emmet.action.expandAbbreviation',
			label: nls.localize2('expandAbbreviationAction', 'Emmet: Expand Abbreviation'),
			precondition: EditorContextKeys.writable,
			actionName: 'expand_abbreviation',
			kbOpts: {
				primary: KeyCode.Tab,
				kbExpr: ContextKeyExpr.and(
					EditorContextKeys.editorTextFocus,
					EditorContextKeys.tabDoesNotMoveFocus,
					ContextKeyExpr.has('config.emmet.triggerExpansionOnTab')
				),
				weight: KeybindingWeight.EditorContrib
			},
			menuOpts: {
				menuId: MenuId.MenubarEditMenu,
				group: '5_insert',
				title: nls.localize(
					{ key: 'miEmmetExpandAbbreviation', comment: ['&& denotes a mnemonic'] },
					'Emmet: E&&xpand Abbreviation'
				),
				order: 3,
				when: IsSessionsWindowContext.negate()
			}
		});
	}
}

registerEditorAction(ExpandAbbreviationAction);
