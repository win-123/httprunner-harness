# Runtime signing and release runbook

## Generate an Ed25519 key pair

Run on a trusted workstation:

```bash
umask 077
openssl genpkey -algorithm ED25519 -out runtime-signing-private.pem
openssl pkey -in runtime-signing-private.pem -pubout -out runtime-signing-public.pem
chmod 600 runtime-signing-private.pem
```

Keep the private key outside the repository and store it in an approved secrets vault. Never commit it or paste it into issues, chats, workflow files, or logs.

## Verify locally

From the repository root:

```bash
HTTPRUNNER_MANIFEST_PRIVATE_KEY="$(cat /secure/path/runtime-signing-private.pem)" \
HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY="$(cat /secure/path/runtime-signing-public.pem)" \
node scripts/runtime/verify-signing-keys.mjs
```

The expected result is `Runtime Ed25519 signing key pair matches an embedded trust anchor.` The verifier does not print key material.

## Configure GitHub

In **Settings → Secrets and variables → Actions**:

- Add repository secret `HTTPRUNNER_MANIFEST_PRIVATE_KEY` with the complete private PEM.
- Add repository variable `HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY` with the complete public PEM.

Never store the private key as a variable or in workflow YAML.

## Publish and verify

1. Run **Actions → HttpRunner managed runtime release** manually from the intended branch, or push an approved `httprunner-runtime-v*` tag.
2. Confirm signing-readiness succeeds before platform builds start.
3. Confirm all four targets finish: macOS x64/ARM64 and Windows x64/ARM64.
4. Confirm the publish job uploads content-addressed binaries and publishes `manifest.json` last.
5. Run **Actions → Desktop installers** manually.
6. Confirm published-manifest verification succeeds and all three installer jobs actually run. A successful workflow with skipped package jobs is not a successful installer build.

The runtime workflow publishes to the fixed `httprunner-runtime-latest` prerelease tag. It reads the runtime version from the pinned upstream HttpRunner source during publication.

## Rotate keys safely

The desktop app trusts public keys embedded at build time. Do not replace the only trusted key before distributing installers that trust its successor.

1. Generate a new Ed25519 pair and securely store its private key.
2. Set `HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY` to a JSON array containing both old and new public PEM strings.
3. Build and distribute desktop installers with the dual-key trust set.
4. Continue signing with the old private key until the new installers are deployed to the supported user base.
5. Switch `HTTPRUNNER_MANIFEST_PRIVATE_KEY` to the new private key; signing-readiness verifies it matches a trusted key.
6. Publish a runtime signed by the new key and verify it with the dual-key trust set.
7. Remove the old public key only in a later installer release after migration.

The trust-anchor parser accepts one to four unique Ed25519 public keys. Never remove an old key merely because a new key has been added.

## Recovery

- If signing-readiness fails, stop; never bypass the gate or publish unsigned binaries.
- If manifest verification fails, do not distribute installers against that manifest.
- If an artifact is missing, repair and rerun the pipeline; never hand-edit a signed manifest.
- Treat a lost private key as a key-rotation event. Do not try to recover it from CI logs or repository history.
