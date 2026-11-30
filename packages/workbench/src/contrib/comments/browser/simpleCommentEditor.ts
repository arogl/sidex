/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { clamp } from '@sidex/base/common/numbers.js';
import { ICodeEditor } from '@sidex/editor/browser/editorBrowser.js';
import {
	EditorAction,
	EditorContributionInstantiation,
	EditorExtensionsRegistry,
	IEditorContributionDescription
} from '@sidex/editor/browser/editorExtensions.js';
import { ICodeEditorService } from '@sidex/editor/browser/services/codeEditorService.js';
import {
	CodeEditorWidget,
	ICodeEditorWidgetOptions
} from '@sidex/editor/browser/widget/codeEditor/codeEditorWidget.js';
import { EditorOption, IEditorOptions } from '@sidex/editor/common/config/editorOptions.js';
import { ILanguageConfigurationService } from '@sidex/editor/common/languages/languageConfigurationRegistry.js';
import { ILanguageFeaturesService } from '@sidex/editor/common/services/languageFeatures.js';
import { CodeActionController } from '@sidex/editor/contrib/codeAction/browser/codeActionController.js';
import { ContextMenuController } from '@sidex/editor/contrib/contextmenu/browser/contextmenu.js';
import { CopyPasteController } from '@sidex/editor/contrib/dropOrPasteInto/browser/copyPasteController.js';
import { DropIntoEditorController } from '@sidex/editor/contrib/dropOrPasteInto/browser/dropIntoEditorController.js';
import { ContentHoverController } from '@sidex/editor/contrib/hover/browser/contentHoverController.js';
import { GlyphHoverController } from '@sidex/editor/contrib/hover/browser/glyphHoverController.js';
import { InlineCompletionsController } from '@sidex/editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js';
import { LinkDetector } from '@sidex/editor/contrib/links/browser/links.js';
import { MessageController } from '@sidex/editor/contrib/message/browser/messageController.js';
import { PlaceholderTextContribution } from '@sidex/editor/contrib/placeholderText/browser/placeholderTextContribution.js';
import { SnippetController2 } from '@sidex/editor/contrib/snippet/browser/snippetController2.js';
import { SuggestController } from '@sidex/editor/contrib/suggest/browser/suggestController.js';
import { IAccessibilityService } from '@sidex/platform/accessibility/common/accessibility.js';
import { MenuId } from '@sidex/platform/actions/common/actions.js';
import { ICommandService } from '@sidex/platform/commands/common/commands.js';
import { IConfigurationService } from '@sidex/platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService, RawContextKey } from '@sidex/platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '@sidex/platform/instantiation/common/instantiation.js';
import { INotificationService } from '@sidex/platform/notification/common/notification.js';
import { IThemeService } from '@sidex/platform/theme/common/themeService.js';
import { IUserInteractionService } from '@sidex/platform/userInteraction/browser/userInteractionService.js';
// Allowed Editor Contributions:
import { MenuPreventer } from '../../codeEditor/browser/menuPreventer.js';
import { SelectionClipboardContributionID } from '../../codeEditor/browser/selectionClipboard.js';
import { TabCompletionController } from '../../snippets/browser/tabCompletion.js';
import { CommentContextKeys } from '../common/commentContextKeys.js';
import { ICommentThreadWidget } from '../common/commentThreadWidget.js';

export const ctxCommentEditorFocused = new RawContextKey<boolean>('commentEditorFocused', false);
export const MIN_EDITOR_HEIGHT = 5 * 18;
export const MAX_EDITOR_HEIGHT = 25 * 18;

export interface LayoutableEditor {
	getLayoutInfo(): { height: number };
}

export class SimpleCommentEditor extends CodeEditorWidget {
	private _parentThread: ICommentThreadWidget;
	private _commentEditorFocused: IContextKey<boolean>;
	private _commentEditorEmpty: IContextKey<boolean>;

	constructor(
		domElement: HTMLElement,
		options: IEditorOptions,
		scopedContextKeyService: IContextKeyService,
		parentThread: ICommentThreadWidget,
		@IInstantiationService instantiationService: IInstantiationService,
		@ICodeEditorService codeEditorService: ICodeEditorService,
		@ICommandService commandService: ICommandService,
		@IThemeService themeService: IThemeService,
		@INotificationService notificationService: INotificationService,
		@IAccessibilityService accessibilityService: IAccessibilityService,
		@ILanguageConfigurationService languageConfigurationService: ILanguageConfigurationService,
		@ILanguageFeaturesService languageFeaturesService: ILanguageFeaturesService,
		@IUserInteractionService userInteractionService: IUserInteractionService
	) {
		const codeEditorWidgetOptions: ICodeEditorWidgetOptions = {
			contributions: <IEditorContributionDescription[]>[
				{
					id: MenuPreventer.ID,
					ctor: MenuPreventer,
					instantiation: EditorContributionInstantiation.BeforeFirstInteraction
				},
				{
					id: ContextMenuController.ID,
					ctor: ContextMenuController,
					instantiation: EditorContributionInstantiation.BeforeFirstInteraction
				},
				{ id: SuggestController.ID, ctor: SuggestController, instantiation: EditorContributionInstantiation.Eager },
				{ id: SnippetController2.ID, ctor: SnippetController2, instantiation: EditorContributionInstantiation.Lazy },
				{
					id: TabCompletionController.ID,
					ctor: TabCompletionController,
					instantiation: EditorContributionInstantiation.Eager
				}, // eager because it needs to define a context key
				...EditorExtensionsRegistry.getSomeEditorContributions([
					CopyPasteController.ID,
					DropIntoEditorController.ID,
					LinkDetector.ID,
					MessageController.ID,
					ContentHoverController.ID,
					GlyphHoverController.ID,
					SelectionClipboardContributionID,
					InlineCompletionsController.ID,
					CodeActionController.ID,
					PlaceholderTextContribution.ID
				])
			],
			contextMenuId: MenuId.SimpleEditorContext
		};

		super(
			domElement,
			options,
			codeEditorWidgetOptions,
			instantiationService,
			codeEditorService,
			commandService,
			scopedContextKeyService,
			themeService,
			notificationService,
			accessibilityService,
			languageConfigurationService,
			languageFeaturesService,
			userInteractionService
		);

		this._commentEditorFocused = ctxCommentEditorFocused.bindTo(scopedContextKeyService);
		this._commentEditorEmpty = CommentContextKeys.commentIsEmpty.bindTo(scopedContextKeyService);
		this._commentEditorEmpty.set(!this.getModel()?.getValueLength());
		this._parentThread = parentThread;

		this._register(this.onDidFocusEditorWidget(_ => this._commentEditorFocused.set(true)));

		this._register(
			this.onDidChangeModelContent(() => this._commentEditorEmpty.set(!this.getModel()?.getValueLength()))
		);
		this._register(this.onDidBlurEditorWidget(_ => this._commentEditorFocused.reset()));
	}

	getParentThread(): ICommentThreadWidget {
		return this._parentThread;
	}

	protected _getActions(): Iterable<EditorAction> {
		return EditorExtensionsRegistry.getEditorActions();
	}

	public override updateOptions(newOptions: Readonly<IEditorOptions> | undefined): void {
		const withLineNumberRemoved: Readonly<IEditorOptions> = { ...newOptions, lineNumbers: 'off' };
		super.updateOptions(withLineNumberRemoved);
	}

	public static getEditorOptions(configurationService: IConfigurationService): IEditorOptions {
		return {
			wordWrap: 'on',
			glyphMargin: false,
			lineNumbers: 'off',
			folding: false,
			selectOnLineNumbers: false,
			scrollbar: {
				vertical: 'visible',
				verticalScrollbarSize: 14,
				horizontal: 'auto',
				useShadows: true,
				verticalHasArrows: false,
				horizontalHasArrows: false,
				alwaysConsumeMouseWheel: false
			},
			overviewRulerLanes: 2,
			lineDecorationsWidth: 0,
			scrollBeyondLastLine: false,
			renderLineHighlight: 'none',
			fixedOverflowWidgets: true,
			acceptSuggestionOnEnter: 'smart',
			minimap: {
				enabled: false
			},
			dropIntoEditor: { enabled: true },
			autoClosingBrackets: configurationService.getValue('editor.autoClosingBrackets'),
			quickSuggestions: false,
			accessibilitySupport: configurationService.getValue<'auto' | 'off' | 'on'>('editor.accessibilitySupport'),
			fontFamily: configurationService.getValue('editor.fontFamily'),
			fontSize: configurationService.getValue('editor.fontSize'),
			allowVariableLineHeights: false
		};
	}
}

export function calculateEditorHeight(
	parentEditor: LayoutableEditor,
	editor: ICodeEditor,
	currentHeight: number
): number {
	const layoutInfo = editor.getLayoutInfo();
	const lineHeight = editor.getOption(EditorOption.lineHeight);
	const contentHeight = (editor._getViewModel()?.getLineCount() ?? 0) * lineHeight; // Can't just call getContentHeight() because it returns an incorrect, large, value when the editor is first created.
	if (contentHeight > layoutInfo.height || (contentHeight < layoutInfo.height && currentHeight > MIN_EDITOR_HEIGHT)) {
		const linesToAdd = Math.ceil((contentHeight - layoutInfo.height) / lineHeight);
		const proposedHeight = layoutInfo.height + lineHeight * linesToAdd;
		return clamp(
			proposedHeight,
			MIN_EDITOR_HEIGHT,
			clamp(parentEditor.getLayoutInfo().height - 90, MIN_EDITOR_HEIGHT, MAX_EDITOR_HEIGHT)
		);
	}
	return currentHeight;
}
