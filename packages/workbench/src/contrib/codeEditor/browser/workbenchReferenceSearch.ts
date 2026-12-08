/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ICodeEditor } from '@sidex/editor/browser/editorBrowser.js';
import { EditorContributionInstantiation, registerEditorContribution } from '@sidex/editor/browser/editorExtensions.js';
import { ICodeEditorService } from '@sidex/editor/browser/services/codeEditorService.js';
import { ReferencesController } from '@sidex/editor/contrib/gotoSymbol/browser/peek/referencesController.js';
import { IConfigurationService } from '@sidex/platform/configuration/common/configuration.js';
import { IContextKeyService } from '@sidex/platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '@sidex/platform/instantiation/common/instantiation.js';
import { INotificationService } from '@sidex/platform/notification/common/notification.js';
import { IStorageService } from '@sidex/platform/storage/common/storage.js';

export class WorkbenchReferencesController extends ReferencesController {
	public constructor(
		editor: ICodeEditor,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ICodeEditorService editorService: ICodeEditorService,
		@INotificationService notificationService: INotificationService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IStorageService storageService: IStorageService,
		@IConfigurationService configurationService: IConfigurationService
	) {
		super(
			false,
			editor,
			contextKeyService,
			editorService,
			notificationService,
			instantiationService,
			storageService,
			configurationService
		);
	}
}

registerEditorContribution(
	ReferencesController.ID,
	WorkbenchReferencesController,
	EditorContributionInstantiation.Lazy
);
