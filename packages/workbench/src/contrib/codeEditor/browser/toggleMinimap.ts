/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize, localize2 } from '@sidex/base/nls.js';
import { Categories } from '@sidex/platform/action/common/actionCommonCategories.js';
import { Action2, MenuId, registerAction2 } from '@sidex/platform/actions/common/actions.js';
import { IConfigurationService } from '@sidex/platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '@sidex/platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '@sidex/platform/instantiation/common/instantiation.js';

/** View > Appearance > Minimap, and "View: Toggle Minimap" in the command palette. */
class ToggleMinimapAction extends Action2 {
	constructor() {
		super({
			id: 'editor.action.toggleMinimap',
			title: {
				...localize2('toggleMinimap', 'Toggle Minimap'),
				mnemonicTitle: localize({ key: 'miMinimap', comment: ['&& denotes a mnemonic'] }, '&&Minimap')
			},
			category: Categories.View,
			f1: true,
			toggled: ContextKeyExpr.equals('config.editor.minimap.enabled', true),
			menu: {
				id: MenuId.MenubarAppearanceMenu,
				group: '4_editor',
				order: 1
			}
		});
	}

	run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		return configurationService.updateValue(
			'editor.minimap.enabled',
			!configurationService.getValue<boolean>('editor.minimap.enabled')
		);
	}
}

registerAction2(ToggleMinimapAction);
