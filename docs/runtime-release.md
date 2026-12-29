# Runtime release operations

The runtime release workflow builds the pinned HttpRunner CLI source commit
`47996ed22fb19dd911e382002cceb898a2897f06` for Windows x64/ARM64 and macOS
x64/ARM64. Go is used only on GitHub-hosted build workers; it is not a user
installation prerequisite.

## One-time signing key setup

Create two independent Ed25519 key pairs in a trusted environment: one for
HttpRunner and one for Node.js. Keep both private keys outside the repository.
Configure the HttpRunner private key as the GitHub Actions secret
`HTTPRUNNER_MANIFEST_PRIVATE_KEY` and its matching public-key PEM as the
repository Actions variable `HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY`. Configure
the Node.js private key as `HTTPRUNNER_NODE_RUNTIME_MANIFEST_PRIVATE_KEY` and
its matching public PEM as `HTTPRUNNER_NODE_RUNTIME_MANIFEST_PUBLIC_KEY`.
In GitHub, these settings are under **Settings -> Secrets and variables ->
Actions**. Do not commit the private key, paste it into issues/chat, or print it
in workflow logs.

For example, a local OpenSSL installation can create the pair:

```sh
openssl genpkey -algorithm ED25519 -out runtime-signing-private.pem
openssl pkey -in runtime-signing-private.pem -pubout -out runtime-signing-public.pem
```

Copy the contents of `runtime-signing-private.pem` into the repository secret
and `runtime-signing-public.pem` into the repository variable. Protect the
private-key file and remove it from temporary locations after securely
configuring the secret. The public key is not secret, but changing it changes
the application's trust root and requires a reviewed application release.

The runtime release workflow checks, before building any binaries, that both
independent key pairs exist, use Ed25519, and match their configured public
keys. A missing or mismatched pair fails the readiness job immediately without
starting the platform builds.

## Publish

After configuring the key pair, use **Actions -> HttpRunner managed runtime
release -> Run workflow**, or push a tag matching `httprunner-runtime-v*`.
The workflow derives the exact version string from the pinned upstream
`internal/version/VERSION` file, injects the pinned source commit into the CLI
version metadata, downloads all four binaries, verifies that each exists,
computes SHA-256 and byte size, signs the manifest with Ed25519, and publishes
the binaries plus `manifest.json` under the release tag
`httprunner-runtime-latest`.

The generated manifest URL is:

`https://github.com/<owner>/<repo>/releases/download/httprunner-runtime-latest/manifest.json`

The workflow is a release implementation, not proof that a release has
succeeded. Check all four build jobs and the publish job before shipping. The
desktop packaging workflow separately requires the same public-key variable
to embed the trust anchor into production installers. The upstream source
commit is deliberately pinned; changing it requires compatibility review and
a new runtime version.

## Independent Node.js runtime signing key

The bundled Agent sidecar also needs a managed Node.js runtime. Its manifest uses
a separate Ed25519 trust root; do not reuse the HttpRunner signing key. Create a
second Ed25519 key pair and configure the private key as the Actions secret
`HTTPRUNNER_NODE_RUNTIME_MANIFEST_PRIVATE_KEY` and the matching public PEM as
the Actions variable `HTTPRUNNER_NODE_RUNTIME_MANIFEST_PUBLIC_KEY`.

The runtime signing-readiness job verifies both key pairs before any platform
build begins. The runtime release workflow creates a signed Node.js 24.22.3
manifest from the official Node.js release index and SHASUMS256 file, verifies
the four official archives, and publishes `node-manifest.json` beside the
HttpRunner manifest under `httprunner-runtime-latest`. The production desktop
workflow verifies both manifests, embeds both public trust anchors and their
immutable release URLs, and stages Node.js, CPython, the offline Python
wheelhouse, and HttpRunner before invoking electron-builder.

The Node.js manifest URL is:

`https://github.com/<owner>/<repo>/releases/download/httprunner-runtime-latest/node-manifest.json`

The desktop packaging workflow requires both public-key variables. If either
is missing, source validation may run, but installer packaging remains deferred.

The offline Python wheelhouse also records a SHA-256 digest for every wheel. The production staging gate checks the wheel files and HttpRunner executable before packaging, and the application verifies every wheel again before creating or repairing its managed Python environment. This prevents a missing, replaced, or corrupted wheel from silently falling back to a network install.
The desktop staging gate also records and verifies the SHA-256 of the extracted Node.js and CPython executables, not only their source archives. The HttpRunner executable and every offline wheel are independently hashed and checked before the installer is built.
## Verify resources inside the final application bundle

The desktop workflow runs `scripts/verify-packaged-runtimes.mjs` after building the Windows unpacked app and after extracting the macOS universal ZIP. It locates the actual `Resources` directory and rechecks the Node.js, CPython, HttpRunner, and offline wheel files against their staged metadata. This is a separate check from the pre-packaging staging gate: it catches resources omitted or changed by electron-builder or the platform packaging step. The verifier has unit coverage for complete bundles, missing executables, modified runtime files and wheels, and the Windows ARM64 x64-emulation layout.
## First-launch architecture selection

At desktop startup, `resolveBundledRuntimeLayout()` maps the host architecture to the staged runtime directories. Windows ARM64 keeps Node.js native ARM64, while CPython and HttpRunner use their x64 payloads under Windows emulation; the Python wheelhouse remains keyed to the native `win32-arm64` target. The desktop passes the selected HttpRunner binary architecture to the workbench runtime manager so the manager validates the bundled `runtime.json` against `win32-x64`, rather than incorrectly comparing it with Electron's `win32-arm64` host architecture. macOS Universal selects the native architecture at launch. Unit tests cover these mappings and offline HttpRunner initialization.
Bundled CPython follows the same startup integrity rule: the workbench validates `runtime.json` (runtime name, version, actual binary target, and executable SHA-256) before invoking Python. `HTTPRUNNER_BUNDLED_PYTHON_TARGET` records the binary architecture separately from the wheelhouse target. This distinction is required on Windows ARM64, where the app uses x64 CPython but installs the native-target `win32-arm64` wheelhouse.
