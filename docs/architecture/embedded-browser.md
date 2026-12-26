# Embedded browser architecture

## Goal

Provide an application-managed browser inside the HttpRunner Harness workbench. Users can open a test environment, sign in, and inspect the target application without installing a separate browser automation stack.

The browser is a first-class horizontal workbench tab. It is not a replacement for HttpRunner:
- the browser is responsible for displaying and navigating the target web application;
- the Agent is responsible for planning and explaining browser tasks when a model is configured;
- HttpRunner remains responsible for API testcase execution and reporting.

Manual browsing must work without configuring an AI model.

## Desktop implementation

Use Electron `WebContentsView` attached to the main `BrowserWindow` content view. Do not use the deprecated `<webview>` element for the workbench browser.

The workbench renderer contains a placeholder element. It reports its viewport rectangle to the desktop preload API; the main process clamps that rectangle to the BrowserWindow content bounds and positions the native `WebContentsView` above the placeholder. The view is hidden and given zero bounds whenever another workbench tab is active.

The browser view is created lazily only when the browser tab becomes visible (or a navigation is explicitly requested), and uses the dedicated persistent session partition:

`persist:httprunner-harness-browser`

This keeps browser cookies and cache separate from Agent credentials and workbench application state.

## IPC boundary

The preload exposes only the following browser operations:
- navigate to an HTTP or HTTPS address;
- back, forward, reload, and stop;
- read current browser state;
- update the native view bounds;
- subscribe to browser state changes.

The renderer cannot access Node.js, filesystem APIs, shell APIs, or generic IPC. Main-process handlers accept requests only from the trusted workbench renderer.

## Navigation and isolation

- Bare public hostnames default to HTTPS.
- localhost and loopback addresses default to HTTP so local development servers are easy to open.
- Explicit HTTP and HTTPS URLs are supported.
- Other protocols are rejected.
- The guest web contents run with context isolation, sandboxing, Node integration disabled, and web security enabled.
- Redirects to non-web protocols are blocked.
- Pop-up windows are denied.
- View bounds are clamped to the workbench content area.

## Workbench layout

The desktop workbench uses a persistent left project rail, horizontal task tabs, and a central task surface:
- the left rail shows the active project and shortcuts to execution, browser, API composition, conversion, workflows, services, UI automation, Python environments, reports, and the Agent;
- the horizontal tabs remain the primary workspace switcher and preserve the existing five-step dynamic guide;
- the browser occupies the central workspace; its native view is aligned to a renderer-owned viewport and hidden with zero bounds when another tab is active;
- the Agent remains available in the project/Agent area and is not required for manual browsing.

The rail is a navigation aid, not a second copy of each module. Selecting a shortcut activates the matching horizontal tab.

## Initial acceptance scope

The first increment covers:
- a horizontal workbench tab named “内置浏览器”;
- URL entry and navigation;
- back, forward, reload, and stop controls;
- loading, ready, error, title, and current URL state;
- a dedicated persistent browser session;
- hide/show and resize/scroll positioning of the native view;
- protocol restrictions and trusted-renderer IPC checks.

This is not yet a full browser or a completed Agent browser operator.

## Follow-up increments

1. Add multi-tab browser sessions and tab lifecycle management.
2. Add download handling, permission prompts, certificate/error pages, and crash recovery.
3. [x] Add an explicit “share current page with Agent” action. The user must confirm before sharing; only the current page URL, title, meta description, and up to 6,000 characters of visible page text are read. Form control values are not collected, and page content is clearly marked as untrusted input to the Agent.
4. Add controlled browser actions (click, type, select, scroll) with user-visible execution steps and confirmation for consequential actions.
5. Connect browser-derived variables and user-approved page observations to HttpRunner testcase generation and debugging.

## Acceptance checklist

- [ ] Windows desktop app can navigate to public HTTPS sites.
- [ ] Windows desktop app can navigate to an HTTP localhost test server.
- [ ] macOS desktop app can navigate to public HTTPS sites.
- [ ] macOS desktop app can navigate to an HTTP localhost test server.
- [ ] Back, forward, reload, and stop work.
- [ ] Switching to another workbench tab hides the native browser view without destroying its session.
- [ ] Returning to the browser tab restores its position and current page.
- [ ] Browser cookies survive application restart in the dedicated partition.
- [ ] file:, data:, javascript:, and other non-web protocols are rejected.
- [ ] Browser content cannot access the workbench preload or Node.js APIs.
- [ ] A browser guest cannot open an uncontrolled popup window.
- [ ] The same manual browsing flow works with no AI model configured.
- [ ] Sharing a page requires explicit confirmation and does not collect form control values.
