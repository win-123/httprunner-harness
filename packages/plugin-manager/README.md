# Plugin Manager

The package provides a host-side registry and lifecycle state for application-known plugin metadata.

## Current contract

A plugin manifest declares:

- `id`, `name`, and strict `major.minor.patch` `version`
- `apiVersion`, matched exactly against the host plugin API
- `installation`: `builtin` or `managed`
- `capabilities`: declared capability identifiers
- optional `runtime.min` / `runtime.max` semantic-version bounds
- optional `required: true` for host capabilities that cannot be disabled

The manager validates manifests, checks compatibility, serializes enable/disable transitions, and delegates durable state writes to the host.

## Security boundary

This package does **not** download, import, evaluate, or execute plugin code. Registration is metadata-only. The Workbench currently exposes the built-in HttpRunner runtime as a required host capability and the Keploy recording converter as a built-in adapter entry. A third-party DeepSeek Harness plugin execution/packaging protocol, trust policy, signing format, and install/upgrade/uninstall workflow are not implemented by this package yet; they must be specified and verified before enabling external plugin code.

The host persists enabled plugin IDs in its application data directory using an atomic file replacement. Unknown persisted IDs are ignored during host registration so a removed catalog entry cannot prevent startup.
