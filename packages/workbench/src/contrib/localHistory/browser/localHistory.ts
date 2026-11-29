/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '@sidex/base/common/codicons.js';
import { safeIntl } from '@sidex/base/common/date.js';
import { language } from '@sidex/base/common/platform.js';
import { localize } from '@sidex/base/nls.js';
import { ContextKeyExpr } from '@sidex/platform/contextkey/common/contextkey.js';
import { WorkbenchListMultiSelection } from '@sidex/platform/list/browser/listService.js';
import { registerIcon } from '@sidex/platform/theme/common/iconRegistry.js';

interface ILocalHistoryDateFormatter {
	format: (timestamp: number) => string;
}

let localHistoryDateFormatter: ILocalHistoryDateFormatter | undefined = undefined;

export function getLocalHistoryDateFormatter(): ILocalHistoryDateFormatter {
	if (!localHistoryDateFormatter) {
		const options: Intl.DateTimeFormatOptions = {
			year: 'numeric',
			month: 'long',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric'
		};
		const formatter = safeIntl.DateTimeFormat(language, options).value;
		localHistoryDateFormatter = {
			format: date => formatter.format(date)
		};
	}

	return localHistoryDateFormatter;
}

export const LOCAL_HISTORY_MENU_CONTEXT_VALUE = 'localHistory:item';
export const LOCAL_HISTORY_MENU_CONTEXT_KEY = ContextKeyExpr.equals('timelineItem', LOCAL_HISTORY_MENU_CONTEXT_VALUE);

/**
 * For commands on a single local history entry, which are hidden when multiple timeline items are selected.
 */
export const LOCAL_HISTORY_SINGLE_ITEM_MENU_CONTEXT_KEY = ContextKeyExpr.and(
	LOCAL_HISTORY_MENU_CONTEXT_KEY,
	WorkbenchListMultiSelection.negate()
);

export const LOCAL_HISTORY_ICON_ENTRY = registerIcon(
	'localHistory-icon',
	Codicon.circleOutline,
	localize('localHistoryIcon', 'Icon for a local history entry in the timeline view.')
);
export const LOCAL_HISTORY_ICON_RESTORE = registerIcon(
	'localHistory-restore',
	Codicon.check,
	localize('localHistoryRestore', 'Icon for restoring contents of a local history entry.')
);
