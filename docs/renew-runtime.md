# Application-managed HttpRunner runtime

The desktop application owns HttpRunner runtime discovery, installation, integrity verification and process lifecycle. End users must not install Go, Python, HttpRunner or the `hrp` executable separately.

## Runtime lifecycle

1. The application fetches a versioned manifest over HTTPS.
2. It verifies the Ed25519 signature before trusting manifest fields.
3. It selects the Windows/macOS artifact for the current CPU architecture.
4. It downloads to an application-private staging directory, enforces size limits, checks SHA-256, runs a version health check, and atomically installs the executable.
5. Workbench starts HttpRunner with an argument array and `shell: false`; it never falls back to PATH or `HRP_BIN`.

## Development release status

The development release workflow now builds the pinned upstream HttpRunner source for Windows x64/ARM64 and macOS x64/ARM64, creates an Ed25519-signed manifest, embeds that run's public trust anchor in each desktop build, and publishes the runtime binaries before the manifest. The desktop workflow then packages Windows x64, Windows ARM64, and macOS Universal installers. A final release-verification job downloads the exact published assets and checks the manifest signature, all four runtime hashes and sizes, the Windows installer PE headers, and the macOS DMG/ZIP structure.

The verified development release for workflow run `50423244206` is [httprunner-dev-50423244206-1](https://github.com/win-123/httprunner-harness/releases/tag/httprunner-dev-50423244206-1). Its workflow completed successfully, including the final published-asset verification job. Development signing keys are generated per run; this is suitable for isolated development builds, not a stable production trust chain.

## Production release prerequisites

A production release still requires a protected, persistent Ed25519 signing key pair: store the private key in the repository's protected Actions secret `HTTPRUNNER_MANIFEST_PRIVATE_KEY` and configure the matching public key as `HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY`. Never commit the private key or paste it into chat. Production signing, Windows code signing, macOS Developer ID signing/notarization, and physical installation/upgrade/uninstall acceptance remain separate release gates.

Do not use placeholder URLs, checksums, keys, or unsigned manifests in a production build.
