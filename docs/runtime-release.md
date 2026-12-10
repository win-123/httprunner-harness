# Runtime release operations

The runtime release workflow builds the pinned HttpRunner CLI source commit
`47996ed22fb19dd911e382002cceb898a2897f06` for Windows x64/ARM64 and macOS
x64/ARM64. Go is used only on GitHub-hosted build workers; it is not a user
installation prerequisite.

## One-time signing key setup

Create one Ed25519 key pair in a trusted environment. Keep the private key
outside the repository and configure it only as the GitHub Actions repository
secret `HTTPRUNNER_MANIFEST_PRIVATE_KEY`. Configure the matching public-key PEM
as the repository Actions variable `HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY`.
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

The runtime release workflow now checks, before building any binaries, that
both settings exist, both keys are Ed25519, and the public key derived from the
private key exactly matches the configured public key. A missing or mismatched
pair fails the readiness job immediately without starting the platform builds.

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
