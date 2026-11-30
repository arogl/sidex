/*---------------------------------------------------------------------------------------------
 *  SideX stand-in for the notebook multi-file diff editor. The real one depends on newer
 *  multi-diff editor widget APIs than SideX's editor layer has (setVariant, layout debug state,
 *  MultiDiffEditorItemLabelKind), so only the identity the notebook diff actions test against
 *  is kept. It never opens; replace with the upstream file when the editor layer is updated.
 *--------------------------------------------------------------------------------------------*/

import { IStorageService } from '@sidex/platform/storage/common/storage.js';
import { ITelemetryService } from '@sidex/platform/telemetry/common/telemetry.js';
import { IThemeService } from '@sidex/platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';

export class NotebookMultiTextDiffEditor extends EditorPane {
	static readonly ID: string = 'multiDiffEditor';

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService
	) {
		super(NotebookMultiTextDiffEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(): void {}

	override layout(): void {}

	showUnchanged(): void {}

	hideUnchanged(): void {}

	getDiffElementViewModel(_item: unknown): unknown {
		return undefined;
	}
}
