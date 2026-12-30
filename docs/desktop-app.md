# Desktop application

The Electron shell starts the Workbench as a managed child process and opens it in a
sandboxed window. It does not require a separately installed Node.js, Go, Python, or
HttpRunner CLI on the end-user machine.

## Development

- Install the root workspace dependencies with `npm install`.
- Build or download the matching HttpRunner runtime resources into
  `desktop-resources/runtime/<platform>-<arch>/`.
- Start the desktop shell with `npm run desktop:start`.
- Create installers with `npm run desktop:dist -- --mac dmg zip --arm64`,
  `npm run desktop:dist -- --mac dmg zip --x64`, or
  `npm run desktop:dist -- --win nsis --x64`.

The installer workflow runs after the bundled HttpRunner runtime workflow succeeds.
It downloads that run's verified runtime artifact and packages native installers
for Apple Silicon macOS, Intel macOS, and Windows x64.

## Runtime layout

The installer places the verified runtime directories under the application's
resources directory:

```text
resources/
  runtime/
    darwin-arm64/
    darwin-x64/
    win32-x64/
```

The Workbench resolves the matching binary from `process.resourcesPath` (passed
to its managed process as `APP_RESOURCES_DIR`) and verifies the manifest and
SHA-256 checksum before execution.

## Current release limitations

The first installer workflow is an unsigned developer build. macOS notarization,
Windows code signing, auto-update, and a public GitHub Release upload are not
configured yet. The installer artifacts are retained by GitHub Actions for 14 days.
