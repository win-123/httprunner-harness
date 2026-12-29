# httprunner-harness product UX

## Product promise

Keep HttpRunner's depth and compatibility while making its capabilities easier to discover, configure, run, and understand. The visual UI supplements existing CLI, testcase formats, and automation workflows; it must not replace or narrow them.

## Main workspaces

### 1. Project home
- Recent projects, environments, devices, and recent runs.
- Import an existing HttpRunner project without forcing a format migration.
- Show runtime availability and missing dependencies clearly.

### 2. API workspace
- Request method, URL, headers, query parameters, body, auth, variables.
- Response viewer with status, headers, body, timing, and assertion results.
- Save request as a reusable testcase step.
- Keep advanced HttpRunner fields accessible rather than hiding unsupported options.

### 3. Visual workflow editor
- Build flows from request, browser, mobile, wait, assertion, extraction, and reusable-step nodes as supported by the selected runtime.
- Drag/reorder steps, edit parameters in a property panel, connect branches where supported.
- Provide a synchronized YAML/JSON source view; round-trip conversion must preserve unknown fields.
- Clearly distinguish visual editor features from features that require source editing.

### 4. Browser and device lab
- Select browser/device/target environment.
- Show live screenshot, step timeline, current action, and failure location.
- Provide safe replay/debug controls.
- Device-specific features are shown only when the underlying HttpRunner runtime and host device support them.

### 5. Run center
- Queue, start, stop, and inspect runs.
- Live logs with severity and search.
- Screenshots, attachments, structured results, and HTML report links.
- Compare historical runs and identify failing steps.

### 6. AI assistant
- Turn natural language into a proposed testcase or workflow.
- Explain failures and suggest fixes.
- Require user confirmation before executing state-changing or potentially destructive actions.
- Show exactly which tool/capability will be invoked.

## UX principles

- Progressive disclosure: simple defaults first, advanced controls remain available.
- Source fidelity: importing/editing/exporting must not silently discard HttpRunner fields.
- Explainability: show the actual generated testcase/command and execution result.
- Reversibility: editing a visual workflow should be undoable and exportable.
- Honest capability state: never show a platform feature as available until runtime detection confirms it.
- Keyboard accessibility and localization from the start.

## MVP screen sequence

1. Project selector and runtime setup.
2. API request editor + response panel.
3. Testcase list and YAML/JSON source editor.
4. Browser run timeline with screenshot and logs.
5. Run history and report detail.
6. AI assistant proposes and explains actions.

Mobile UI, performance-test dashboards, advanced visual branching, and deep native desktop control should be delivered incrementally without removing their underlying HttpRunner support.
