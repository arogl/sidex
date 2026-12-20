/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '@sidex/base/common/lifecycle.js';
import { join } from '@sidex/base/common/path.js';
import { URI } from '@sidex/base/common/uri.js';
import { generateUuid } from '@sidex/base/common/uuid.js';
import { tmpdir } from 'os';
import { MainContext } from '../common/extHost.protocol.js';
import { IExtHostCommands } from '../common/extHostCommands.js';
import { IExtHostRpcService } from '../common/extHostRpcService.js';

export class ExtHostDownloadService extends Disposable {
	constructor(@IExtHostRpcService extHostRpc: IExtHostRpcService, @IExtHostCommands commands: IExtHostCommands) {
		super();

		const proxy = extHostRpc.getProxy(MainContext.MainThreadDownloadService);

		commands.registerCommand(false, '_workbench.downloadResource', async (resource: URI): Promise<any> => {
			const location = URI.file(join(tmpdir(), generateUuid()));
			await proxy.$download(resource, location);
			return location;
		});
	}
}
