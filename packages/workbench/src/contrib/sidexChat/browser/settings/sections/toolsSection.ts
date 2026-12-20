/*---------------------------------------------------------------------------------------------
 *  Tools & MCPs section for SideX Settings panel.
 *  Context, auto-run, applying changes, inline editing, and voice settings.
 *--------------------------------------------------------------------------------------------*/

import type { SettingsSection } from '../sidexSettingsPanel.js';
import { createCustomDropdown } from '../sidexSettingsStyles.js';
import {
	AUTO_RUN_CHANGED_EVENT,
	AUTO_RUN_MODES,
	AUTO_RUN_SETTING_KEY,
	DEFAULT_AUTO_RUN_MODE,
	readSavedChoice,
	readSavedFlag
} from './toolsSettingsValues.js';

type TauriInvoke = ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null;

export class ToolsSection implements SettingsSection {
	private _container: HTMLElement | null = null;
	private _invoke: TauriInvoke;

	constructor(
		invoke: TauriInvoke,
		private readonly _renderAfterContext?: (container: HTMLElement) => void
	) {
		this._invoke = invoke;
	}

	async render(container: HTMLElement): Promise<void> {
		this._container = container;

		const title = document.createElement('div');
		title.className = 'sidex-settings-section-title';
		title.textContent = 'Tools & MCPs';
		container.appendChild(title);

		this._renderContext(container);
		this._renderAfterContext?.(container);
		this._renderAutoRun(container);
	}

	private _renderContext(container: HTMLElement): void {
		const sectionTitle = this._sectionTitle('Context');
		container.appendChild(sectionTitle);

		const card = document.createElement('div');
		card.className = 'sidex-settings-card';

		const webSearchRow = this._createRow(card, 'Web Search Tool', '');
		this._addToggle(webSearchRow, true, 'tools.webSearch');

		const autoWebRow = this._createRow(card, 'Auto-Accept Web Search', 'Enabled by Run Everything Auto-Run Mode');
		this._addToggle(autoWebRow, true, 'tools.autoAcceptWebSearch');

		const webFetchRow = this._createRow(card, 'Web Fetch Tool', '');
		this._addToggle(webFetchRow, true, 'tools.webFetch');

		container.appendChild(card);
	}

	private _renderAutoRun(container: HTMLElement): void {
		const sectionTitle = this._sectionTitle('Auto-Run');
		container.appendChild(sectionTitle);

		const card = document.createElement('div');
		card.className = 'sidex-settings-card';

		const modeRow = this._createRow(card, 'Auto-Run Mode', '');
		this._addSelect(modeRow, [...AUTO_RUN_MODES], DEFAULT_AUTO_RUN_MODE, AUTO_RUN_SETTING_KEY);

		container.appendChild(card);
	}

	private _sectionTitle(text: string): HTMLElement {
		const wrap = document.createElement('div');
		wrap.className = 'sidex-settings-subsection-header';
		const el = document.createElement('div');
		el.className = 'sidex-settings-section-title';
		el.textContent = text;
		wrap.appendChild(el);
		return wrap;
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
		toggle.addEventListener('click', () => {
			toggle.classList.toggle('on');
			const value = toggle.classList.contains('on');
			if (this._invoke) {
				this._invoke('settings_update', { key: settingKey, value, scope: 'user' }).catch(() => {});
			}
		});
		row.querySelector('.sidex-settings-row-action')!.appendChild(toggle);
		this._loadSaved(settingKey, saved => {
			toggle.classList.toggle('on', readSavedFlag(saved, initialState));
		});
		return toggle;
	}

	private _addSelect(row: HTMLElement, options: string[], defaultValue: string, settingKey: string): HTMLElement {
		const dropdown = createCustomDropdown(options, defaultValue, newValue => {
			if (this._invoke) {
				this._invoke('settings_update', { key: settingKey, value: newValue, scope: 'user' })
					.then(() => {
						if (settingKey === AUTO_RUN_SETTING_KEY) {
							window.dispatchEvent(new CustomEvent(AUTO_RUN_CHANGED_EVENT));
						}
					})
					.catch(() => {});
			}
		});
		row.querySelector('.sidex-settings-row-action')!.appendChild(dropdown);
		this._loadSaved(settingKey, saved => {
			(dropdown as any).setValue(readSavedChoice(saved, options, defaultValue));
		});
		return dropdown;
	}

	/** Reads a saved setting once and hands it over; the row keeps its default if nothing is saved. */
	private _loadSaved(settingKey: string, apply: (saved: unknown) => void): void {
		if (!this._invoke) {
			return;
		}
		this._invoke('settings_get', { section: settingKey })
			.then(apply)
			.catch(() => {});
	}

	dispose(): void {
		this._container = null;
	}
}
