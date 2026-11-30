/*---------------------------------------------------------------------------------------------
 *  SideX - A fast, native code editor
 *  Copyright (c) Siden Technologies, Inc. MIT Licensed.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '@sidex/base/common/event.js';
import { InstantiationType, registerSingleton } from '@sidex/platform/instantiation/common/extensions.js';
import { createDecorator } from '@sidex/platform/instantiation/common/instantiation.js';

// --- IAccessibleViewService ---
const IAccessibleViewService = createDecorator<IAccessibleViewService>('accessibleViewService');
interface IAccessibleViewService {
	readonly _serviceBrand: undefined;
	show(..._args: any[]): void;
}
class NullAccessibleViewService implements IAccessibleViewService {
	declare readonly _serviceBrand: undefined;
	show() {}
}
registerSingleton(IAccessibleViewService, NullAccessibleViewService, InstantiationType.Delayed);

// --- IWorkbenchIssueService ---
// Without this registration, any code path that injects the issue reporter
// (e.g. PromptExtensionInstallFailureAction after a failed extension install)
// crashes with "UNKNOWN service workbenchIssueService". SideX has no issue
// reporter window; reporting is a no-op.
import { IWorkbenchIssueService } from './contrib/issue/common/issue.js';

class NullWorkbenchIssueService implements IWorkbenchIssueService {
	declare readonly _serviceBrand: undefined;
	async openReporter(): Promise<void> {
		// no-op: SideX does not bundle the issue reporter
	}
}
registerSingleton(IWorkbenchIssueService, NullWorkbenchIssueService, InstantiationType.Delayed);
