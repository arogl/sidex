/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore, IDisposable } from '@sidex/base/common/lifecycle.js';
import { URI } from '@sidex/base/common/uri.js';
import { mock } from '@sidex/base/test/common/mock.js';
import { IConfigurationService } from '@sidex/platform/configuration/common/configuration.js';
import { TestConfigurationService } from '@sidex/platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '@sidex/platform/dialogs/common/dialogs.js';
import { TestDialogService } from '@sidex/platform/dialogs/test/common/testDialogService.js';
import { IEnvironmentService } from '@sidex/platform/environment/common/environment.js';
import { IInstantiationService } from '@sidex/platform/instantiation/common/instantiation.js';
import {
	createServices,
	ServiceIdCtorPair,
	TestInstantiationService
} from '@sidex/platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '@sidex/platform/log/common/log.js';
import { INotificationService } from '@sidex/platform/notification/common/notification.js';
import { TestNotificationService } from '@sidex/platform/notification/test/common/testNotificationService.js';
import { IThemeService } from '@sidex/platform/theme/common/themeService.js';
import { TestThemeService } from '@sidex/platform/theme/test/common/testThemeService.js';
import { IUndoRedoService } from '@sidex/platform/undoRedo/common/undoRedo.js';
import { UndoRedoService } from '@sidex/platform/undoRedo/common/undoRedoService.js';
import { ILanguageService } from '../../common/languages/language.js';
import { ILanguageConfigurationService } from '../../common/languages/languageConfigurationRegistry.js';
import { PLAINTEXT_LANGUAGE_ID } from '../../common/languages/modesRegistry.js';
import { TextModel } from '../../common/model/textModel.js';
import {
	BracketPairColorizationOptions,
	DefaultEndOfLine,
	ITextBufferFactory,
	ITextModelCreationOptions
} from '../../common/model.js';
import {
	ILanguageFeatureDebounceService,
	LanguageFeatureDebounceService
} from '../../common/services/languageFeatureDebounce.js';
import { ILanguageFeaturesService } from '../../common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../common/services/languageFeaturesService.js';
import { LanguageService } from '../../common/services/languageService.js';
import { IModelService } from '../../common/services/model.js';
import { ModelService } from '../../common/services/modelService.js';
import { ITextResourcePropertiesService } from '../../common/services/textResourceConfiguration.js';
import { ITreeSitterLibraryService } from '../../common/services/treeSitter/treeSitterLibraryService.js';
import { TestLanguageConfigurationService } from './modes/testLanguageConfigurationService.js';
import { TestTextResourcePropertiesService } from './services/testTextResourcePropertiesService.js';
import { TestTreeSitterLibraryService } from './services/testTreeSitterLibraryService.js';

class TestTextModel extends TextModel {
	public registerDisposable(disposable: IDisposable): void {
		this._register(disposable);
	}
}

export function withEditorModel(text: string[], callback: (model: TextModel) => void): void {
	const model = createTextModel(text.join('\n'));
	callback(model);
	model.dispose();
}

export interface IRelaxedTextModelCreationOptions {
	tabSize?: number;
	indentSize?: number | 'tabSize';
	insertSpaces?: boolean;
	detectIndentation?: boolean;
	trimAutoWhitespace?: boolean;
	defaultEOL?: DefaultEndOfLine;
	isForSimpleWidget?: boolean;
	largeFileOptimizations?: boolean;
	bracketColorizationOptions?: BracketPairColorizationOptions;
}

function resolveOptions(_options: IRelaxedTextModelCreationOptions): ITextModelCreationOptions {
	const defaultOptions = TextModel.DEFAULT_CREATION_OPTIONS;
	return {
		tabSize: typeof _options.tabSize === 'undefined' ? defaultOptions.tabSize : _options.tabSize,
		indentSize: typeof _options.indentSize === 'undefined' ? defaultOptions.indentSize : _options.indentSize,
		insertSpaces: typeof _options.insertSpaces === 'undefined' ? defaultOptions.insertSpaces : _options.insertSpaces,
		detectIndentation:
			typeof _options.detectIndentation === 'undefined' ? defaultOptions.detectIndentation : _options.detectIndentation,
		trimAutoWhitespace:
			typeof _options.trimAutoWhitespace === 'undefined'
				? defaultOptions.trimAutoWhitespace
				: _options.trimAutoWhitespace,
		defaultEOL: typeof _options.defaultEOL === 'undefined' ? defaultOptions.defaultEOL : _options.defaultEOL,
		isForSimpleWidget:
			typeof _options.isForSimpleWidget === 'undefined' ? defaultOptions.isForSimpleWidget : _options.isForSimpleWidget,
		largeFileOptimizations:
			typeof _options.largeFileOptimizations === 'undefined'
				? defaultOptions.largeFileOptimizations
				: _options.largeFileOptimizations,
		bracketPairColorizationOptions:
			typeof _options.bracketColorizationOptions === 'undefined'
				? defaultOptions.bracketPairColorizationOptions
				: _options.bracketColorizationOptions
	};
}

export function createTextModel(
	text: string | ITextBufferFactory,
	languageId: string | null = null,
	options: IRelaxedTextModelCreationOptions = TextModel.DEFAULT_CREATION_OPTIONS,
	uri: URI | null = null
): TextModel {
	const disposables = new DisposableStore();
	const instantiationService = createModelServices(disposables);
	const model = instantiateTextModel(instantiationService, text, languageId, options, uri);
	model.registerDisposable(disposables);
	return model;
}

export function instantiateTextModel(
	instantiationService: IInstantiationService,
	text: string | ITextBufferFactory,
	languageId: string | null = null,
	_options: IRelaxedTextModelCreationOptions = TextModel.DEFAULT_CREATION_OPTIONS,
	uri: URI | null = null
): TestTextModel {
	const options = resolveOptions(_options);
	return instantiationService.createInstance(TestTextModel, text, languageId || PLAINTEXT_LANGUAGE_ID, options, uri);
}

export function createModelServices(
	disposables: DisposableStore,
	services: ServiceIdCtorPair<any>[] = []
): TestInstantiationService {
	return createServices(
		disposables,
		services.concat([
			[INotificationService, TestNotificationService],
			[IDialogService, TestDialogService],
			[IUndoRedoService, UndoRedoService],
			[ILanguageService, LanguageService],
			[ILanguageConfigurationService, TestLanguageConfigurationService],
			[IConfigurationService, TestConfigurationService],
			[ITextResourcePropertiesService, TestTextResourcePropertiesService],
			[IThemeService, TestThemeService],
			[ILogService, NullLogService],
			[
				IEnvironmentService,
				new (class extends mock<IEnvironmentService>() {
					override isBuilt: boolean = true;
					override isExtensionDevelopment: boolean = false;
				})()
			],
			[ILanguageFeatureDebounceService, LanguageFeatureDebounceService],
			[ILanguageFeaturesService, LanguageFeaturesService],
			[IModelService, ModelService],
			[IModelService, ModelService],
			[ITreeSitterLibraryService, TestTreeSitterLibraryService]
		])
	);
}
