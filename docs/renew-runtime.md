# Application-managed HttpRunner runtime

The desktop application owns HttpRunner runtime discovery, installation, integrity verification and process lifecycle. End users must not install Go, Python, HttpRunner or the `hrp` executable separately.

## Runtime lifecycle

1. The application fetches a versioned manifest over HTTPS.
2. It verifies the Ed25519 signature before trusting manifest fields.
3. It selects the Windows/macOS artifact for the current CPU architecture.
4. It downloads to an application-private staging directory, enforces size limits, checks SHA-256, runs a version health check, and atomically installs the executable.
5. Workbench starts HttpRunner with an argument array and `shell: false`; it never falls back to PATH or `HRP_BIN`.

## Build/release prerequisites

The repository still needs a trusted release workflow that builds the pinned upstream HttpRunner source for Windows x64/ARM64 and macOS x64/ARM64, publishes immutable artifacts, generates the manifest, and signs it with a protected Ed25519 private key. Until that workflow has produced real artifacts and the matching public key is embedded in a release build, runtime status correctly reports that the managed runtime is not configured.

Do not use placeholder URLs, checksums, keys, or unsigned manifests in a production build.
