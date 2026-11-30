/*---------------------------------------------------------------------------------------------
 *  SideX: the upstream file also defines NotebookMultiDiffEditorWidgetInput, which extends the
 *  newer MultiDiffEditorInput. SideX's multi diff editor input has a smaller constructor, so only
 *  the notebook diff input is kept. Opening a multi diff therefore shows the regular notebook
 *  diff. Replace with the upstream file when the multi diff editor is brought up to date.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '@sidex/base/common/uri.js';
import { IInstantiationService } from '@sidex/platform/instantiation/common/instantiation.js';
import { NotebookDiffEditorInput } from '../../common/notebookDiffEditorInput.js';

export const NotebookMultiDiffEditorScheme = 'multi-cell-notebook-diff-editor';

export class NotebookMultiDiffEditorInput extends NotebookDiffEditorInput {
	static override create(
		instantiationService: IInstantiationService,
		resource: URI,
		name: string | undefined,
		description: string | undefined,
		originalResource: URI,
		viewType: string
	) {
		return NotebookDiffEditorInput.create(
			instantiationService,
			resource,
			name,
			description,
			originalResource,
			viewType
		);
	}
}
