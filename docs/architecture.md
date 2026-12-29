# httprunner-harness architecture

## Goals

httprunner-harness is a Windows/macOS desktop product and orchestration layer, not a replacement test runner. It combines a friendly visual workspace with the existing capabilities of HttpRunner and the agent/plugin foundation of DeepSeek Harness.

## High-level design

```text
+----------------------------------------------------------+
|                    httprunner-harness Desktop UI                      |
| projects | visual editor | AI assistant | run monitor   |
+----------------------------+-----------------------------+
                             |
+----------------------------v-----------------------------+
|               DeepSeek Harness / Cordis                  |
|       agent runtime | models | sessions | plugins        |
+-------------------+----------------------+---------------+
                    |                      |
          +---------v---------+   +--------v---------------+
          | httprunner-harness task/policy |   | Integration plugins    |
          | approvals/audit   |   | HttpRunner / desktop   |
          +---------+---------+   +--------+---------------+
                    |                      |
          +---------v---------+   +--------v---------------+
          | Permission broker |   | Local capability hosts  |
          | timeout/cancel    |   | hrp MCP / native APIs   |
          +-------------------+   +------------------------+
```

## Agent foundation

Extend DeepSeek Harness through documented packages, plugin registrations, and supported extension points. Avoid maintaining a private fork of the agent loop unless a proven extension gap requires it. Pin the upstream revision used for each integration and record compatibility changes. DeepSeek Harness is in developer preview, so integration tests must guard against upstream breaking changes.

## HttpRunner integration

Treat the bundled HttpRunner v5 Go executable as an independently versioned executable. Its immutable source commit is recorded in `runtime.lock.json`; do not silently substitute v4 binaries. The httprunner-harness adapter is responsible for:
- locating and validating the configured executable;
- starting and supervising supported CLI/MCP processes;
- discovering MCP tools and schemas rather than assuming a static tool inventory;
- translating tool calls and structured results;
- propagating cancellation and enforcing timeouts/output limits;
- recording safe invocation metadata, exit status, and artifacts.

Do not interpolate model-generated text into shell command strings. Use executable + argument arrays, controlled environment variables, and approved working directories.

## Desktop runtime

Expose platform-neutral contracts. Native implementations live behind OS-specific modules:
- Windows: UI Automation, controlled input injection, supported screen-capture APIs.
- macOS: Accessibility APIs, CoreGraphics, ScreenCaptureKit.

The runtime must report unavailable permissions clearly and must never bypass operating-system consent/security controls.

## Task, policy, and audit

Each tool invocation declares capability, risk level, input schema, timeout, cancellation behavior, and audit metadata. Destructive or privacy-sensitive actions require explicit approval. Users can inspect, pause, and cancel active tasks where the underlying operation supports cancellation.

## Security invariants

1. No tool receives broader filesystem or desktop access than necessary.
2. Model-generated content is untrusted input.
3. Permission checks occur at the execution boundary, not only in the UI.
4. Long-running operations use bounded timeouts and cancellation where supported.
5. Screenshots, recordings, request payloads, and logs may contain sensitive data.
6. Secrets belong in the OS credential store, not plaintext settings or logs.
