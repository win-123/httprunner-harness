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

Use Actions -> HttpRunner managed runtime release -> Run workflow and provide
a runtime version label such as `5.0.0-47996ed`. The workflow downloads all
four binaries, verifies that each exists, computes SHA-256 and byte size,
signs the manifest with Ed25519, and publishes the binaries plus
`manifest.json` under the release tag `httprunner-runtime-latest`.

The generated manifest URL is:

`https://github.com/<owner>/<repo>/releases/download/httprunner-runtime-latest/manifest.json`

The workflow is a release implementation, not proof that a release has
succeeded. Check all four build jobs and the publish job before shipping.
The upstream source commit is deliberately pinned; changing it requires
compatibility review and a new runtime version.

## Validation caveat

The Workbench's health check expects `hrp -v` output to contain the manifest
version. Confirm this against the produced binaries before publishing a
production manifest. If the upstream CLI version output does not expose the
chosen label, adapt the health check and add an integration test rather than
loosening integrity verification.
