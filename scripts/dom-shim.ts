// Gives bun test a DOM (window, document, HTMLElement, ...) so VS Code's
// browser-layer unit tests can run. Loaded before the mocha shim via bunfig.toml.
//
// happy-dom's GlobalRegistrator replaces every global, including setTimeout and
// fetch, which breaks Vite and other Bun-side code that shares the process. So
// only DOM names that Bun does not already define are copied onto globalThis,
// and `window` and `document` point at one happy-dom Window.
import { Window } from 'happy-dom';

const g = globalThis as Record<string, unknown>;

if (typeof g.window === 'undefined') {
	const win = new Window({ url: 'http://localhost/' });
	g.window = win;
	g.document = win.document;
	for (const key of Object.getOwnPropertyNames(win)) {
		if (key in g || key.startsWith('_') || key === 'happyDOM') {
			continue;
		}
		try {
			g[key] = (win as unknown as Record<string, unknown>)[key];
		} catch {
			// some window properties are accessors that throw outside a page
		}
	}
}

// Bun defines a global `postMessage` (a worker API) that does nothing on the main
// thread, and `addEventListener`. platform.ts then picks `setTimeout0IsFaster`
// and waits for a `message` event that never comes, which stalls the virtual-time
// scheduler used by runWithFakedTimers. Deliver the event ourselves, on the real
// setImmediate so a faked setTimeout cannot swallow it.
{
	const realSetImmediate = setImmediate;
	g.postMessage = (data: unknown) => {
		realSetImmediate(() => {
			const event = new Event('message') as Event & { data?: unknown; source?: unknown };
			event.data = data;
			event.source = globalThis;
			(globalThis as unknown as EventTarget).dispatchEvent(event);
		});
	};
}
