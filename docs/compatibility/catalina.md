# macOS Catalina (10.15) compatibility investigation

Status: **blocked / not releasable** (2026-12-26)

This document records the verified runtime constraints for the Intel macOS 10.15.7 target. A successful macOS build or a universal DMG is not evidence that the application runs on Catalina.

## Current application runtime requirements

- The desktop application currently declares Electron `^38.0.0`.
- Electron 33 and later no longer support macOS 10.15; Chromium requires macOS 11 or later. Electron 32 is therefore only a candidate for a Catalina-specific desktop shell, not a complete compatibility solution.
- The managed Agent Sidecar pins `@deepseek-ai/dsh` and `@deepseek-ai/dsh-sdk-client` to `0.3.0-rc.4`.
- The Sidecar package declares Node `^24.22.3 || >=26.13.1` and its startup code enforces the same minimum.
- The Sidecar uses the SDK approval-request flow (`approvalRequests: true` and the client request handler). This is part of the current Agent behavior and must not be silently removed to make an older runtime start.

## Why the official Node runtime cannot be used

The official Node 24 macOS binaries target macOS 13.5 or later. The Node 24 line therefore cannot be treated as a Catalina runtime.

Downgrading to Node 22 is not a valid one-line fix:
- the current Sidecar and SDK require Node 24.22.3 or newer;
- the older DeepSeek Harness release line that accepted Node 22 does not expose the same approval-request API used by this Sidecar;
- official Node 22 macOS x64 binaries target macOS 11.0, which is still newer than Catalina 10.15.

References:
- [Node.js supported platforms and macOS binary target](https://github.com/nodejs/node/blob/main/BUILDING.md)
- [Node.js issue: Node 24 on Catalina and libc++ incompatibility](https://github.com/nodejs/node/issues/58772)
- [Electron 33 release notes: Catalina support removed](https://www.electronjs.org/blog/electron-33-0)

## Release decision

Do not publish the existing Electron 38 / Node 24 package as Catalina-compatible. Do not publish an Electron 32 + Node 22 combination as a full-featured Catalina build: it would not preserve the current Agent approval flow and its Node 22 binary target is still too new for Catalina.

A Catalina build can be marked supported only after all of the following pass on a real Catalina 10.15.7 Intel machine (or a faithful Catalina test environment):

1. The desktop shell launches and renders the workbench.
2. All native modules load without missing-symbol or deployment-target errors.
3. The bundled managed Node runtime starts on Catalina and reports its expected version.
4. The DeepSeek Harness SDK initializes, starts a session, and completes an Agent run.
5. The approval request round-trip (allow, reject, cancel, timeout) works.
6. HttpRunner execution works offline after installation, without requiring a separately installed Node, Python, or `hrp` CLI.
7. The packaged DMG installs and launches from a clean user account.

Until these checks pass, Catalina is **unsupported / unverified**. Builds for newer macOS versions must remain separate and must not inherit a Catalina compatibility label.

## Next engineering experiment

If Catalina support remains a hard requirement, evaluate a custom Node 24 runtime built with a Catalina deployment target. This is an experiment, not an approved release path: setting `MACOSX_DEPLOYMENT_TARGET=10.15` alone does not prove compatibility with Catalina's system libraries or libc++ symbols. Inspect linked libraries and symbol availability, then run the full Sidecar and approval-flow smoke tests on Catalina. If the runtime cannot pass those tests, keep Catalina blocked rather than degrading Agent capabilities silently.
