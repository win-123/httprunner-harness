# Native desktop runtime

OS-specific implementations will live here behind `@httprunner-harness/contracts`.

```text
native/desktop-runtime/
  windows/   Windows UI Automation, capture, controlled input
  darwin/    macOS Accessibility, CoreGraphics, ScreenCaptureKit
```

Implementations must enumerate capabilities and OS permission state, request permissions only through supported OS mechanisms, return structured permission errors, and support cancellation/timeouts where possible. Do not claim support until verified by OS-specific tests. Never bypass OS consent or security controls.

No native control implementation or Electron/Tauri desktop packaging shell is included in this repository scaffold yet. The runtime workflow currently publishes verified per-platform binaries and a combined packaging artifact; connecting those files to an actual desktop installer remains a separate integration step.
