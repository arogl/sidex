/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '@sidex/base/common/lifecycle.js';
import { Schemas } from '@sidex/base/common/network.js';
import { URI } from '@sidex/base/common/uri.js';
import { ICodeEditor } from '@sidex/editor/browser/editorBrowser.js';
import { ICodeEditorService } from '@sidex/editor/browser/services/codeEditorService.js';
import { IEditorContribution, ScrollType } from '@sidex/editor/common/editorCommon.js';
import { ILanguageService } from '@sidex/editor/common/languages/language.js';
import { ITextModel } from '@sidex/editor/common/model.js';
import { IModelService } from '@sidex/editor/common/services/model.js';
import { ITextModelContentProvider, ITextModelService } from '@sidex/editor/common/services/resolverService.js';
import { ITextResourceEditorInput } from '@sidex/platform/editor/common/editor.js';
import { applyTextEditorOptions } from '../../../common/editor/editorOptions.js';
import { SimpleCommentEditor } from './simpleCommentEditor.js';

export class CommentsInputContentProvider extends Disposable implements ITextModelContentProvider, IEditorContribution {
	public static readonly ID = 'comments.input.contentProvider';

	constructor(
		@ITextModelService textModelService: ITextModelService,
		@ICodeEditorService codeEditorService: ICodeEditorService,
		@IModelService private readonly _modelService: IModelService,
		@ILanguageService private readonly _languageService: ILanguageService
	) {
		super();
		this._register(textModelService.registerTextModelContentProvider(Schemas.commentsInput, this));

		this._register(
			codeEditorService.registerCodeEditorOpenHandler(
				async (
					input: ITextResourceEditorInput,
					editor: ICodeEditor | null,
					_sideBySide?: boolean
				): Promise<ICodeEditor | null> => {
					if (!(editor instanceof SimpleCommentEditor)) {
						return null;
					}

					if (editor.getModel()?.uri.toString() !== input.resource.toString()) {
						return null;
					}

					if (input.options) {
						applyTextEditorOptions(input.options, editor, ScrollType.Immediate);
					}
					return editor;
				}
			)
		);
	}

	async provideTextContent(resource: URI): Promise<ITextModel | null> {
		const existing = this._modelService.getModel(resource);
		return existing ?? this._modelService.createModel('', this._languageService.createById('markdown'), resource);
	}
}
