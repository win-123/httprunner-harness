# Runtime release operations

The runtime release workflow builds the pinned HttpRunner CLI source commit
`47996ed22fb19dd911e382002cceb898a2897f06` for Windows x64/ARM64 and macOS
x64/ARM64. Go is used only on GitHub-hosted build workers; it is not a user
installation prerequisite.

## One-time signing key setup

Generate an Ed25519 private key in a trusted environment and store the PEM
private key as the GitHub Actions secret `HTTPRUNNER_MANIFEST_PRIVATE_KEY`.
Never commit the private key or print it in workflow logs. Derive the matching
public key and embed that public key in the signed desktop application build
as `HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY`. The public key is not secret,
but changing it changes the application's trust root and requires a reviewed
application release.

The current Workbench accepts the public key through its environment at
runtime. A production desktop packaging step must inject the reviewed public
key automatically; end users must not be asked to configure it.

## Publish

Use Actions -> HttpRunner managed runtime release -> Run workflow. The workflow
derives the exact version string from the pinned upstream `internal/version/VERSION`
file, injects the pinned source commit into the CLI version metadata, downloads
all four binaries, verifies that each exists, computes SHA-256 and byte size,
signs the manifest with Ed25519, and publishes the binaries plus
`manifest.json` under the release tag `httprunner-runtime-latest`.

The generated manifest URL is:

`https://github.com/<owner>/<repo>/releases/download/httprunner-runtime-latest/manifest.json`

The workflow is a release implementation, not proof that a release has
succeeded. Check all four build jobs and the publish job before shipping.
The upstream source commit is deliberately pinned; changing it requires
compatibility review and a new runtime version.

## Validation caveat

The pinned upstream source embeds its version string in `internal/version/VERSION`;
the workflow reads that exact value for the manifest. The CLI's `-v` output
includes that version string, so the runtime manager can compare the installed
binary with the signed manifest version. The workflow also injects the exact
pinned commit into the CLI version metadata.
