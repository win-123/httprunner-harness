# Runtime signing and release operations

## One-time Ed25519 key setup

Generate the key pair in a trusted machine or approved secret-management environment:

```bash
openssl genpkey -algorithm ED25519 -out httprunner-runtime-private.pem
openssl pkey -in httprunner-runtime-private.pem -pubout -out httprunner-runtime-public.pem
```

Store the entire PEM private key as the repository Actions secret named
`HTTPRUNNER_MANIFEST_PRIVATE_KEY`. Never commit it, paste it into an issue,
or print it in Actions logs. The matching public key is not secret.

With GitHub CLI, after authenticating with repository administration access:

```bash
gh secret set HTTPRUNNER_MANIFEST_PRIVATE_KEY --repo win-123/httprunner-harness < httprunner-runtime-private.pem
gh variable set HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY --repo win-123/httprunner-harness < httprunner-runtime-public.pem
```

The desktop packaging script derives the public trust anchor from the private
signing key when the secret is present. The repository variable is a public-key
fallback for packaging environments that intentionally do not receive the
private key. The runtime publishing workflow requires the private secret and
checks it before building any binaries. Both workflows reject non-Ed25519 keys.

Keep the private key in the team's approved secret manager. Loss of the private
key requires a reviewed trust-root rotation and a new desktop application
release; never silently replace the public key for an existing installation.

## Runtime release

Run Actions -> HttpRunner managed runtime release -> Run workflow, or push a
reviewed `httprunner-runtime-v*` tag. The workflow builds the pinned HttpRunner
source for Windows x64/ARM64 and macOS x64/ARM64, computes SHA-256 and byte size,
signs the manifest, and publishes four binaries plus `manifest.json`.

The desktop application fetches the signed manifest from the
`httprunner-runtime-latest` GitHub Release. Users do not configure signing keys,
Python, HttpRunner, or command-line tools.

## Verification before shipping

Confirm signing-key validation, all four runtime build jobs, manifest
publication, Windows and macOS desktop packaging, and real installation plus
an `hrp -v` health check on clean machines. A green workflow alone does not
replace testing downloaded installers.
