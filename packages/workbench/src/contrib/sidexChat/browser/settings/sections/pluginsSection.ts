/*---------------------------------------------------------------------------------------------
 *  Plugins section for SideX Settings panel.
 *  Browser automation settings and installed MCP server management.
 *--------------------------------------------------------------------------------------------*/

import { isWindows } from '@sidex/base/common/platform.js';
import { MCP_SERVERS_CHANGED_EVENT } from '../../../../chat/common/tools/mcpTools.js';
import type { SettingsSection } from '../sidexSettingsPanel.js';
import { createCustomDropdown } from '../sidexSettingsStyles.js';
import {
	errorMessage,
	formatServerOutput,
	type IMcpServerRow,
	isRemoteTransport,
	isSignedIn,
	newServerConfig,
	oauthAction,
	toServerRows
} from './mcpServerList.js';

type TauriInvoke = ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null;

export class PluginsSection implements SettingsSection {
	private _container: HTMLElement | null = null;
	private _invoke: TauriInvoke;
	private _mcpListEl: HTMLElement | null = null;
	private _addFormVisible = false;
	/** Why the last connect or add of a server failed, shown under its name until the next try. */
	private readonly _errors = new Map<string, string>();
	/** Servers whose sign-in is open in the browser. */
	private readonly _signingIn = new Set<string>();
	private _formErrorEl: HTMLElement | null = null;

	constructor(invoke: TauriInvoke) {
		this._invoke = invoke;
	}

	async render(container: HTMLElement): Promise<void> {
		this._container = container;

		const title = document.createElement('div');
		title.className = 'sidex-settings-section-title';
		title.textContent = 'Plugins';
		container.appendChild(title);

		const desc = document.createElement('div');
		desc.className = 'sidex-settings-row-description';
		desc.style.marginBottom = '16px';
		desc.textContent = 'Extend SideX with community plugins';
		container.appendChild(desc);

		await this._renderMcpSection(container);
	}

	/** Drawn by the Tools & MCPs screen, between Context and Auto-Run. */
	renderBrowserSection(container: HTMLElement): void {
		// A sub-heading like Context and Auto-Run: it is drawn on the Tools & MCPs page, under that page's title.
		const header = document.createElement('div');
		header.className = 'sidex-settings-subsection-header';
		const sectionTitle = document.createElement('div');
		sectionTitle.className = 'sidex-settings-section-title';
		sectionTitle.textContent = 'Browser';
		header.appendChild(sectionTitle);
		container.appendChild(header);

		const card = document.createElement('div');
		card.className = 'sidex-settings-card';

		const autoRow = this._createRow(card, 'Browser Automation', 'Choose browser automation framework');
		this._addSelect(autoRow, ['Off', 'Playwright', 'Puppeteer'], 'Off', 'sidex.plugins.browserAutomation');

		const localhostRow = this._createRow(
			card,
			'Show Localhost Links in Browser',
			'Auto open localhost links detected in output'
		);
		this._addToggle(localhostRow, true, 'sidex.plugins.showLocalhostLinks');

		container.appendChild(card);
	}

	private async _renderMcpSection(container: HTMLElement): Promise<void> {
		const sectionHeader = document.createElement('div');
		sectionHeader.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-top:24px;';

		const sectionTitle = document.createElement('div');
		sectionTitle.className = 'sidex-settings-section-title';
		sectionTitle.style.margin = '0';
		sectionTitle.textContent = 'Installed MCP Servers';
		sectionHeader.appendChild(sectionTitle);

		const addBtn = document.createElement('button');
		addBtn.className = 'sidex-settings-btn sidex-settings-btn-primary';
		addBtn.textContent = '+ New MCP Server';
		addBtn.addEventListener('click', () => this._toggleAddForm());
		sectionHeader.appendChild(addBtn);

		container.appendChild(sectionHeader);

		const formCard = document.createElement('div');
		formCard.className = 'sidex-settings-card sidex-settings-mcp-form';
		formCard.style.display = 'none';
		formCard.dataset.role = 'mcp-add-form';

		this._buildAddForm(formCard);
		container.appendChild(formCard);

		this._mcpListEl = document.createElement('div');
		this._mcpListEl.className = 'sidex-settings-card';
		container.appendChild(this._mcpListEl);

		await this._refreshServers();
	}

	/** Tells the chat to list the desktop's connected tools again, so its tool list follows what happened here. */
	private _announceChange(): void {
		window.dispatchEvent(new Event(MCP_SERVERS_CHANGED_EVENT));
	}

	private async _refreshServers(): Promise<void> {
		let servers: IMcpServerRow[] = [];
		if (this._invoke) {
			try {
				servers = await this._withSignInState(toServerRows(await this._invoke('mcp_list_servers')));
			} catch (error) {
				console.warn('[sidex-mcp] could not list servers', error);
			}
		}
		this._renderServerList(servers);
	}

	/** Marks which servers that run over the network have a saved sign-in. */
	private async _withSignInState(servers: IMcpServerRow[]): Promise<IMcpServerRow[]> {
		const invoke = this._invoke;
		if (!invoke) {
			return servers;
		}
		return Promise.all(
			servers.map(async server => {
				if (!isRemoteTransport(server.transport)) {
					return server;
				}
				try {
					return { ...server, signedIn: isSignedIn(await invoke('mcp_oauth_status', { serverName: server.name })) };
				} catch {
					return { ...server, signedIn: false };
				}
			})
		);
	}

	/** Opens the browser to sign in to a server, then connects it with the new sign-in. */
	private _signIn(name: string): void {
		const invoke = this._invoke;
		if (!invoke || this._signingIn.has(name)) {
			return;
		}
		this._signingIn.add(name);
		this._errors.delete(name);
		void this._refreshServers();
		invoke('mcp_oauth_sign_in', { serverName: name })
			.then(() => invoke('mcp_connect', { serverName: name }))
			.catch(error => this._errors.set(name, errorMessage(error)))
			.finally(() => {
				this._signingIn.delete(name);
				this._announceChange();
				void this._refreshServers();
			});
	}

	private _signOut(name: string): void {
		const invoke = this._invoke;
		if (!invoke) {
			return;
		}
		this._errors.delete(name);
		invoke('mcp_oauth_sign_out', { serverName: name })
			.catch(error => this._errors.set(name, errorMessage(error)))
			.finally(() => {
				this._announceChange();
				void this._refreshServers();
			});
	}

	private _renderServerList(servers: IMcpServerRow[]): void {
		if (!this._mcpListEl) {
			return;
		}
		this._mcpListEl.innerHTML = '';

		if (servers.length === 0) {
			const empty = document.createElement('div');
			empty.style.cssText = 'padding:16px;font-size:12px;color:var(--vscode-descriptionForeground);text-align:center;';
			empty.textContent = 'No MCP servers installed. Click "New MCP Server" to add one.';
			this._mcpListEl.appendChild(empty);
			return;
		}

		for (const server of servers) {
			const item = document.createElement('div');
			item.className = 'sidex-settings-row';

			const left = document.createElement('div');
			left.style.cssText = 'display:flex;align-items:center;gap:8px;';

			const statusDot = document.createElement('span');
			statusDot.style.cssText = `width:8px;height:8px;border-radius:50%;flex-shrink:0;background:${server.status === 'running' ? 'var(--vscode-testing-iconPassed)' : this._errors.has(server.name) ? 'var(--vscode-testing-iconFailed)' : 'var(--vscode-descriptionForeground)'};`;
			left.appendChild(statusDot);

			const info = document.createElement('div');
			const nameEl = document.createElement('div');
			nameEl.className = 'sidex-settings-row-label';
			nameEl.textContent = server.name;
			info.appendChild(nameEl);

			const toolsEl = document.createElement('div');
			toolsEl.className = 'sidex-settings-row-description';
			const failure = this._errors.get(server.name);
			toolsEl.textContent = this._signingIn.has(server.name)
				? 'Waiting for you to finish signing in in the browser…'
				: failure
					? failure
					: `${server.toolCount} tool${server.toolCount !== 1 ? 's' : ''} · ${server.status} · ${server.transport}${server.signedIn ? ' · signed in' : ''}`;
			if (failure && !this._signingIn.has(server.name)) {
				toolsEl.style.color = 'var(--vscode-errorForeground)';
			}
			info.appendChild(toolsEl);

			const outputEl = document.createElement('pre');
			outputEl.style.cssText =
				'display:none;margin:6px 0 0;padding:6px 8px;max-width:420px;max-height:160px;overflow:auto;font-size:11px;white-space:pre-wrap;border-radius:3px;background:var(--vscode-textCodeBlock-background);';
			info.appendChild(outputEl);
			left.appendChild(info);

			item.appendChild(left);

			const action = document.createElement('div');
			action.className = 'sidex-settings-row-action';
			action.style.cssText = 'display:flex;align-items:center;gap:8px;';

			if (server.transport === 'stdio') {
				const outputBtn = document.createElement('span');
				outputBtn.className = 'codicon codicon-output';
				outputBtn.style.cssText = 'cursor:pointer;color:var(--vscode-descriptionForeground);';
				outputBtn.title = 'Show what this server printed to stderr';
				outputBtn.addEventListener('click', () => {
					if (outputEl.style.display !== 'none') {
						outputEl.style.display = 'none';
						return;
					}
					outputEl.textContent = 'Loading…';
					outputEl.style.display = 'block';
					const read = this._invoke
						? this._invoke('mcp_server_output', { serverName: server.name })
						: Promise.resolve([]);
					read.then(
						lines => (outputEl.textContent = formatServerOutput(lines)),
						error => (outputEl.textContent = errorMessage(error))
					);
				});
				action.appendChild(outputBtn);
			}

			const signInAction = this._signingIn.has(server.name) ? undefined : oauthAction(server, failure);
			if (signInAction) {
				const signInBtn = document.createElement('span');
				signInBtn.style.cssText = 'cursor:pointer;font-size:12px;color:var(--vscode-textLink-foreground);';
				signInBtn.textContent = signInAction === 'sign-in' ? 'Sign in' : 'Sign out';
				signInBtn.title =
					signInAction === 'sign-in'
						? 'Open the browser to sign in to this server'
						: 'Forget the sign-in and disconnect this server';
				signInBtn.addEventListener('click', () =>
					signInAction === 'sign-in' ? this._signIn(server.name) : this._signOut(server.name)
				);
				action.appendChild(signInBtn);
			}

			const toggle = document.createElement('div');
			toggle.className = 'sidex-settings-toggle' + (server.enabled ? ' on' : '');
			toggle.addEventListener('click', () => {
				toggle.classList.toggle('on');
				const enabled = toggle.classList.contains('on');
				if (this._invoke) {
					const cmd = enabled ? 'mcp_connect' : 'mcp_disconnect';
					this._errors.delete(server.name);
					this._invoke(cmd, { serverName: server.name })
						.then(() => console.info(`[sidex-mcp] Plugins toggle: ${cmd} '${server.name}' done`))
						.catch(error => {
							console.warn(`[sidex-mcp] Plugins toggle: ${cmd} '${server.name}' failed: ${errorMessage(error)}`);
							this._errors.set(server.name, errorMessage(error));
						})
						.finally(() => {
							this._announceChange();
							void this._refreshServers();
						});
				}
			});
			action.appendChild(toggle);

			const removeBtn = document.createElement('span');
			removeBtn.className = 'codicon codicon-trash';
			removeBtn.style.cssText = 'cursor:pointer;color:var(--vscode-descriptionForeground);';
			removeBtn.title = 'Remove server';
			removeBtn.addEventListener('click', () => {
				if (this._invoke) {
					this._invoke('mcp_remove_server', { serverName: server.name })
						.then(() => this._errors.delete(server.name))
						.catch(error => this._errors.set(server.name, errorMessage(error)))
						.finally(() => {
							this._announceChange();
							void this._refreshServers();
						});
				}
			});
			action.appendChild(removeBtn);

			item.appendChild(action);
			this._mcpListEl.appendChild(item);
		}
	}

	private _buildAddForm(formCard: HTMLElement): void {
		const fields = [
			{ label: 'Server Name', placeholder: 'my-server', key: 'name' },
			{ label: 'Command', placeholder: 'npx -y @modelcontextprotocol/server-...', key: 'command' },
			{ label: 'Arguments', placeholder: '--port 3000', key: 'args' }
		];

		for (const field of fields) {
			const row = document.createElement('div');
			row.className = 'sidex-settings-row';

			const left = document.createElement('div');
			const label = document.createElement('div');
			label.className = 'sidex-settings-row-label';
			label.textContent = field.label;
			left.appendChild(label);
			row.appendChild(left);

			const action = document.createElement('div');
			action.className = 'sidex-settings-row-action';
			const wrapper = document.createElement('div');
			wrapper.className = 'sidex-input-wrapper';
			wrapper.style.width = '220px';
			const input = document.createElement('input');
			input.type = 'text';
			input.placeholder = field.placeholder;
			input.dataset.field = field.key;
			wrapper.appendChild(input);
			action.appendChild(wrapper);
			row.appendChild(action);

			formCard.appendChild(row);
		}

		const btnRow = document.createElement('div');
		btnRow.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;padding-top:8px;';

		const cancelBtn = document.createElement('button');
		cancelBtn.className = 'sidex-settings-btn';
		cancelBtn.textContent = 'Cancel';
		cancelBtn.addEventListener('click', () => this._toggleAddForm());
		btnRow.appendChild(cancelBtn);

		const saveBtn = document.createElement('button');
		saveBtn.className = 'sidex-settings-btn sidex-settings-btn-primary';
		saveBtn.textContent = 'Add Server';
		saveBtn.addEventListener('click', () => this._submitNewServer(formCard));
		btnRow.appendChild(saveBtn);

		formCard.appendChild(btnRow);

		this._formErrorEl = document.createElement('div');
		this._formErrorEl.style.cssText =
			'padding:4px 0;font-size:12px;color:var(--vscode-errorForeground);white-space:pre-wrap;display:none;';
		formCard.appendChild(this._formErrorEl);
	}

	private _showFormError(message: string | undefined): void {
		if (!this._formErrorEl) {
			return;
		}
		this._formErrorEl.textContent = message ?? '';
		this._formErrorEl.style.display = message ? '' : 'none';
	}

	private _toggleAddForm(): void {
		if (!this._container) {
			return;
		}
		const form = this._container.querySelector('[data-role="mcp-add-form"]') as HTMLElement | null;
		if (!form) {
			return;
		}
		this._addFormVisible = !this._addFormVisible;
		form.style.display = this._addFormVisible ? '' : 'none';
	}

	private _submitNewServer(formCard: HTMLElement): void {
		const inputs = formCard.querySelectorAll('input[data-field]');
		const values: Record<string, string> = {};
		inputs.forEach(input => {
			const el = input as HTMLInputElement;
			values[el.dataset.field!] = el.value.trim();
		});

		const config = newServerConfig(
			{ name: values.name ?? '', command: values.command ?? '', args: values.args ?? '' },
			isWindows
		);
		if (!config) {
			this._showFormError('Enter a server name and a command.');
			return;
		}
		if (!this._invoke) {
			return;
		}
		const invoke = this._invoke;
		this._showFormError(undefined);
		invoke('mcp_add_server', { config })
			.then(
				() => {
					inputs.forEach(input => ((input as HTMLInputElement).value = ''));
					// Added; if it will not start, the reason belongs to its own row.
					return invoke('mcp_connect', { serverName: config.name }).catch(error => {
						this._errors.set(config.name, errorMessage(error));
					});
				},
				error => {
					// Not added (for instance the name is taken). The row with that name is another server,
					// so the reason is shown in the form and never on that row.
					this._showFormError(errorMessage(error));
				}
			)
			.finally(() => {
				this._announceChange();
				void this._refreshServers();
			});
	}

	private _createRow(parent: HTMLElement, label: string, description?: string): HTMLElement {
		const row = document.createElement('div');
		row.className = 'sidex-settings-row';

		const left = document.createElement('div');
		const lbl = document.createElement('div');
		lbl.className = 'sidex-settings-row-label';
		lbl.textContent = label;
		left.appendChild(lbl);

		if (description) {
			const desc = document.createElement('div');
			desc.className = 'sidex-settings-row-description';
			desc.textContent = description;
			left.appendChild(desc);
		}
		row.appendChild(left);

		const action = document.createElement('div');
		action.className = 'sidex-settings-row-action';
		row.appendChild(action);

		parent.appendChild(row);
		return row;
	}

	private _addToggle(row: HTMLElement, initialState: boolean, settingKey: string): HTMLElement {
		const toggle = document.createElement('div');
		toggle.className = 'sidex-settings-toggle' + (initialState ? ' on' : '');

		if (this._invoke) {
			this._invoke('settings_get', { section: settingKey })
				.then(val => {
					if (val === true) {
						toggle.classList.add('on');
					} else if (val === false) {
						toggle.classList.remove('on');
					}
				})
				.catch(() => {});
		}

		toggle.addEventListener('click', () => {
			toggle.classList.toggle('on');
			const value = toggle.classList.contains('on');
			if (this._invoke) {
				this._invoke('settings_update', { key: settingKey, value: JSON.stringify(value), scope: 'user' }).catch(
					() => {}
				);
			}
		});
		row.querySelector('.sidex-settings-row-action')!.appendChild(toggle);
		return toggle;
	}

	private _addSelect(row: HTMLElement, options: string[], defaultValue: string, settingKey: string): HTMLElement {
		const dropdown = createCustomDropdown(options, defaultValue, newValue => {
			if (this._invoke) {
				this._invoke('settings_update', { key: settingKey, value: JSON.stringify(newValue), scope: 'user' }).catch(
					() => {}
				);
			}
		});

		if (this._invoke) {
			this._invoke('settings_get', { section: settingKey })
				.then(val => {
					if (val && typeof val === 'string') {
						(dropdown as any).setValue(val);
					}
				})
				.catch(() => {});
		}

		row.querySelector('.sidex-settings-row-action')!.appendChild(dropdown);
		return dropdown;
	}

	dispose(): void {
		this._container = null;
		this._mcpListEl = null;
	}
}
