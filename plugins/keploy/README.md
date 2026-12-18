# Keploy integration plugin

This optional plugin converts Keploy API test-suite YAML and native HTTP recording documents (`version: api.keploy.io/v1beta1`, `kind: Http`) into HttpRunner v5 testcase YAML. Keploy records traffic; HttpRunner remains the execution engine in HttpRunner Harness.

## Supported input

- Native Keploy HTTP test recordings with `spec.req`, `spec.resp`, and `spec.assertions.noise`.
- Keploy API test-suite YAML with ordered `name` / `steps` entries.
- HTTP methods, URLs, query parameters, request headers, JSON/raw bodies, extraction paths, and supported assertions.
- Recorded response status, stable response headers, and response-body fields.
- Keploy noise paths are excluded from generated response validators.

## Safety and fidelity

- Credential-bearing headers (Authorization, Cookie, API keys) are omitted and reported as warnings.
- Transport-managed headers (Host, Content-Length, Connection, Transfer-Encoding) are omitted so HttpRunner can generate correct values.
- Keploy dependency mocks and `secret.yaml` are not imported. The generated testcase still calls the real dependencies unless the user configures an equivalent test environment.
- gRPC and other non-HTTP recordings are reported as unsupported.
- Unsupported assertions and cases with no stable response validators are reported rather than silently treated as fully covered.
- Review recorded request/response bodies for secrets and personal data before saving or committing generated tests.

## Execution acceptance

The pinned HttpRunner real-engine workflow converts a native Keploy `kind: Http` fixture, writes the generated testcase, and executes it against a local HTTP fixture server. This verifies the generated testcase schema and a real request/response assertion path. It does not yet verify a live Keploy CLI capture or dependency-mock replay.

## Not yet implemented

- Application-managed Keploy CLI installation and record/stop lifecycle.
- Workbench import preview, field-level redaction, and destination selection.
- Translation of Keploy dependency mocks into an equivalent HttpRunner test environment.
- Full compatibility across Keploy CLI versions and non-HTTP protocols.

Upstream references:
- https://keploy.io/docs/quickstart/samples-microservices/
- https://keploy.io/docs/traffic-replay/auto-replay/noise/
- https://httprunner.com/docs/user-guide/enhance-tests/validate/
