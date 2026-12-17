# Real HttpRunner API acceptance

The real-engine acceptance test is opt-in. It starts a loopback-only mock HTTP server and invokes the actual `hrp` executable; it does not substitute mocked process output.

## Run

Use the `hrp` executable from the same pinned HttpRunner runtime artifact that the desktop app installs:

```sh
HTTPRUNNER_HRP_BIN=/absolute/path/to/hrp node --test apps/workbench/test/http-runner-real-api.integration.test.mjs
```

The test verifies a real POST request, HttpRunner v5 response validators, extraction of `body.token`, interpolation of `$token` into a later request's Authorization header, and a deliberately failing status assertion that must produce a non-zero process result.

If `HTTPRUNNER_HRP_BIN` is not set, Node marks the test skipped. A skipped test is not evidence of compatibility. The test uses no external network service and removes its temporary testcase workspace after execution.
