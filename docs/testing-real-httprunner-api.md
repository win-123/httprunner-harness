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
