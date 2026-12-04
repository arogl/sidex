# Testing

## Default run

`bun test` runs the unit tests: `packages/build` plus the VS Code unit tests that have been ported into the layer packages. The pre-push hook and CI run it, so it has to stay green.

Two preload scripts (`bunfig.toml`) let upstream VS Code tests run unchanged:

- `scripts/mocha-shim.ts` maps mocha's TDD globals (`suite`, `test`, `setup`, `teardown`, `suiteSetup`, `suiteTeardown`) onto `bun:test`.
- `scripts/dom-shim.ts` adds a happy-dom `window` and `document`, so browser-layer tests can run. It only adds names Bun does not already define, so Bun's timers and `fetch` are untouched.

## Ported tests that do not pass yet

Upstream tests for the ported multi-diff editor, comments and notebook code are in the tree next to the code they test. The ones that do not pass under `bun test` yet are listed in `pathIgnorePatterns` in `bunfig.toml`, so the default run stays green.

Run all of them, including the listed ones:

```bash
bun run test:upstream
```

`bunfig.upstream.toml` skips only the two files that hang. When a listed file passes, remove it from `pathIgnorePatterns`.

Known causes of the files that still fail:

- **`currentTest.file is not set`** (`notebookStickyScroll.test.ts`). `base/test/common/snapshot.ts` reads `this.currentTest.file`, which the mocha shim does not provide.
- **No canvas** (`cellEditorOverflowWidgets.test.ts`). happy-dom returns `null` from `canvas.getContext('2d')`, so `canvasCtx.clearRect` throws.
- **One failing assertion** (`cellToolbars.test.ts`, 1 of 11) and failures in `commentsView.test.ts` (3 of 3) and `multiDiffEditorWithFileList.test.ts` (2 of 10).
- **Hangs.** `cellOperations.test.ts` and `notebookTextModel.test.ts` never finish, so `bunfig.upstream.toml` skips them.

Fake timers work under bun (the dom shim delivers `postMessage`, which `setTimeout0` waits on), so `runWithFakedTimers` tests run.

## Porting tests

When a feature is ported from VS Code, port its tests with it and add any test support files they import (`workbenchTestServices`, `testNotebookEditor`, mocks). The tests are not type-checked by `tsc` (`**/test/**` is excluded from `tsconfig.json`), so run them.

## Headless boot smoke test

`bun run smoke:boot` starts the Vite dev server, opens it in headless Chromium with a mocked Tauri bridge (in-memory file system, a few canned command results) and checks that the workbench boots, the command palette, Settings, Extensions and Explorer open, and nothing logs an unexpected error. It catches missing imports, constructors that throw at startup and views that fail to render. It does not exercise the Rust backend, WebView2 or real extensions.

It needs the `playwright` package and its Chromium, which are not repo dependencies. Install them once with `bun run smoke:setup` (Node only, so the same on Windows, macOS and Linux). It installs into `~/.cache/sidex-playwright` (`%USERPROFILE%\.cache\sidex-playwright` on Windows), outside the workspace because npm cannot install into it (the `workspace:` protocol) and this keeps `bun.lock` clean. The script looks there automatically; set `PLAYWRIGHT_MODULE` or `CHROMIUM_PATH` to use an existing install. Options: `--out <dir>` saves a screenshot per step, `--trace-invokes` and `--list-invokes` show the Tauri commands called. Tolerated console errors are listed in `scripts/boot-smoke.allow`. It is not wired into CI yet.
