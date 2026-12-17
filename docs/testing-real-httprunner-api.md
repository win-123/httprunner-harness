# Real HttpRunner API acceptance

This opt-in acceptance test uses the application's own signed-manifest runtime manager. It downloads/verifies/installs the same managed HttpRunner runtime used by the desktop app, then launches it through the runtime manager's supervised process and lease lifecycle. It does not accept an arbitrary PATH binary.

## Run

Run on a supported Windows or macOS host with the runtime manifest URL and Ed25519 public key configured:

```sh
HTTPRUNNER_RUNTIME_MANIFEST_URL=https://your-host/runtime-manifest.json \\
HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY='-----BEGIN PUBLIC KEY-----...' \\
node --test apps/workbench/test/http-runner-real-api.integration.test.mjs
```

The test verifies JSON and YAML testcase loading, real POST/GET requests, HttpRunner v5 response validators, extraction of `body.token`, interpolation of `$token` into a later request's Authorization header, YAML `config.variables`, project `.env` lookup through `${ENV(...)}`, and a project-root `debugtalk.py` function registered through `funppy` and invoked as `${sum_two(20, 22)}`. It also checks that the function result is passed to the mock API as `42`, and a deliberately failing status assertion that must produce a non-zero process result.

The test is skipped when run on unsupported hosts or without the signed runtime configuration. A skipped test is not evidence of HttpRunner compatibility. It uses a loopback-only mock HTTP server and removes its temporary runtime/testcase workspace after execution.


The `debugtalk.py` case exercises HttpRunner's Python plugin contract. It does not yet prove that the desktop application bundles a Python interpreter or can bootstrap the plugin environment on a clean machine; that remains a separate packaging/runtime acceptance item.


## Application-managed Python plugin environment

The desktop runtime manager exposes a Python virtual-environment directory at `<application-data>/runtime/python-venv`. The engine service passes this exact directory to HttpRunner through its root-level `--venv` option for `run`, `pytest`, and `scaffold`. This prevents HttpRunner from silently placing its plugin environment in a shared user-level `.hrp/venv` and keeps plugin dependencies scoped to the application data directory.

Important limitation: HttpRunner's pinned v5 implementation still calls its Python environment bootstrapper, which needs a Python 3 interpreter available to create/populate that venv and install `funppy` (and `httprunner` during scaffold). This change manages the venv location; it does **not** bundle Python or prove a clean machine without Python can run Python plugins. Bundling and signing a supported Python runtime for Windows/macOS remains the next packaging task.


## Pinned CPython runtime artifacts (Round 364)

The runtime package now contains a reviewed CPython 3.11.18 artifact catalog from Astral's `python-build-standalone` release `20261215`, with exact SHA-256 digests and sizes for macOS x64/ARM64 and Windows x64/ARM64. The catalog rejects non-HTTPS/non-GitHub URLs, unexpected asset names, unsupported architectures, incomplete target sets, and malformed checksums.

This is a **pinned artifact catalog only**. It does not yet download, extract, install, or activate Python, and it does not yet make a clean-machine `debugtalk.py` run independent of system Python. That requires the next integration stage: safe archive extraction, executable health checks, venv bootstrap using the bundled interpreter, and PATH injection into supervised HttpRunner processes.
