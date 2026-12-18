# Keploy integration plugin

This plugin imports native Keploy HTTP recording documents (\`version: api.keploy.io/v1beta1\`, \`kind: Http\`) and Keploy API test-suite YAML into HttpRunner v5 testcase YAML. Keploy remains an independent traffic-recording tool; HttpRunner remains the execution engine inside HttpRunner Harness.

## Current scope

- Parse one or more YAML suite documents using Keploy's `name` / `steps` format.
- Convert HTTP method, URL, request headers/body, extraction variables, and supported assertions.\n- For native recordings, generate status, stable response-header, and response-body validators while excluding Keploy noise paths.
- Emit HttpRunner testcase YAML files.
- Omit credential-bearing request headers (Authorization, Cookie, API keys) and report warnings so users can configure secrets through the approved HttpRunner secret/environment mechanism.
- Report unsupported assertions and testcases without response validators instead of claiming full semantic equivalence.

## Deliberate non-goals

- This importer does not import Keploy dependency mocks or `secret.yaml`.
- It does not invoke Keploy, start a recording, or send traffic to an application.
- It does not claim compatibility with every internal `keploy/tests` recording schema. Initial support targets the documented Keploy API Test Suite YAML format.
- Conversion is not execution acceptance. Generated cases must be reviewed and run against the intended service.

## Next integration steps

1. Add a Keploy CLI lifecycle adapter with application-managed installation and explicit record/stop controls.
2. Import native recorded test-case YAML once its exact versioned schema is covered by fixtures.
3. Add UI preview, field redaction, conversion diagnostics, and destination selection.
4. Validate generated files with the pinned HttpRunner v5 runtime and compare request/response behavior.

Upstream documentation: https://keploy.io/docs/running-keploy/api-test-generator/
