# Keploy to HttpRunner integration

## Product contract

Keploy is an optional recording/import plugin. HttpRunner remains the native execution engine. The first milestone converts Keploy's documented API test-suite YAML into HttpRunner v5 YAML without requiring users to install Keploy or HttpRunner globally.

## Data flow

```text
Keploy recording / API test suite
             |
             v
      Keploy importer
             |
             v
   schema validation + warnings
             |
             v
 HttpRunner testcase YAML preview
             |
             v
 user review / secret configuration
             |
             v
 application-managed HttpRunner runtime
             |
             v
       run history + report
```

## Security and fidelity

- Never import Keploy `secret.yaml` or dependency mocks as testcase content.
- Credential-bearing headers are omitted by default and surfaced as warnings.
- Imported body fields may also contain secrets; the UI must provide a review/redaction step before saving or committing generated cases.
- Unsupported Keploy assertions must be visible in conversion diagnostics.
- A generated testcase with no supported response validators must be labeled as incomplete until reviewed.
- Do not invoke recording against a user's service without an explicit user action.
- Do not claim that Keploy's own replay mocks are equivalent to HttpRunner behavior. The first milestone transfers HTTP request/response expectations only.

## Compatibility scope

Initial converter support targets the documented Keploy API Test Suite YAML structure: suite `name`, ordered `steps`, HTTP `method`, `url`, `headers`, `body`, optional `extract`, and supported `assert` entries. The native CLI recording format and mock schema require separate versioned fixtures and acceptance tests before import is enabled for them.

## Acceptance checklist

- [x] Parse single and multi-document suite YAML.
- [x] Convert request method, URL, headers, JSON/raw body, extraction and supported assertions.
- [x] Omit credential-bearing headers with explicit diagnostics.
- [x] Report unsupported assertions and missing response validators.
- [ ] Add pinned HttpRunner real-engine execution test for generated cases.
- [ ] Add versioned fixtures from actual `keploy record` output.
- [ ] Add Keploy CLI managed lifecycle and desktop UI.
- [ ] Add import preview, secret mapping, and end-to-end user acceptance.
