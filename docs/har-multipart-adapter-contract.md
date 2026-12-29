# HAR multipart compatibility adapter — implementation contract

## Status

Design verified against the exact HttpRunner source revision bundled by this repository:

- Upstream commit: `47996ed22fb19dd911e382002cceb898a2897f06`
- HAR conversion: `convert/from_har.go`
- Request schema: `step_request.go`
- Multipart runtime: `internal/builtin/function.go`

This document is an implementation contract, not a claim that HAR multipart import is implemented or accepted.

## Confirmed upstream behavior

The pinned native HAR converter's `makeRequestBody()` handles JSON, URL-encoded form data, and plain text. Other MIME types fall through a TODO branch. In particular, `multipart/form-data` is not mapped into a request body or upload map.

The pinned HttpRunner runtime does support multipart requests independently:

- `Request.Upload` is serialized as `request.upload` in JSON/YAML.
- `initUpload()` sets the multipart content type from the runtime-generated boundary and uses the multipart encoder as the request body.
- `multipartEncoder()` accepts ordinary text fields and file paths.
- A file item uses the form `@"<path>";type=<mime>;filename=<name>`.
- The encoder reads the referenced file from disk when the testcase executes.

Relevant pinned source:
- [HAR body conversion](https://github.com/httprunner/httprunner/blob/47996ed22fb19dd911e382002cceb898a2897f06/convert/from_har.go#L505-L540)
- [Request upload field and initialization](https://github.com/httprunner/httprunner/blob/47996ed22fb19dd911e382002cceb898a2897f06/step_request.go#L42-L58)
- [Multipart encoder and file handling](https://github.com/httprunner/httprunner/blob/47996ed22fb19dd911e382002cceb898a2897f06/internal/builtin/function.go#L79-L140)
- [Multipart value parsing](https://github.com/httprunner/httprunner/blob/47996ed22fb19dd911e382002cceb898a2897f06/internal/builtin/function.go#L158-L222)

## Adapter boundary

Keep `hrp convert --from-har` as the canonical converter. The Harness adapter should be a post-conversion compatibility step, not a fork or replacement converter.

1. Continue to create the selected, digest-checked temporary HAR using the existing selection flow.
2. Run the pinned native `hrp convert --from-har --to-yaml`.
3. Inspect only selected HAR entries whose request `postData.mimeType` is `multipart/form-data`.
4. Match generated testcase steps to their source HAR entries by deterministic selected-entry order, and fail closed if the counts or request identities do not match.
5. Preserve all native-generated request fields. Add only the missing `request.upload` map and remove a stale literal multipart Content-Type header if present; HttpRunner itself must generate the boundary.
6. Keep materialized file assets in a per-conversion asset directory under the workspace. Pass those paths into the run's existing cleanup lifecycle together with the temporary HAR. Do not leave generated assets after failed scheduling, cancellation, completion, or app shutdown.
7. Do not rewrite or collapse repeated ordinary form fields silently. If the pinned `upload` map cannot represent the source field multiplicity, report the request as unsupported rather than dropping data.

## HAR file-content safety

HAR 1.2 `postData.params[]` exposes `name`, optional `value`, optional `fileName`, and optional `contentType`. The presence of `fileName` identifies a file parameter, but it does not prove that the export contains recoverable original bytes.

- Never read a local path from a HAR field or treat `fileName` as a path.
- Never fabricate an empty file when `value` is absent or empty.
- Do not assume a JSON string in `value` is a lossless representation of arbitrary binary file bytes. The pinned HAR parameter struct has no per-file encoding field.
- Until an explicit, verified encoding contract exists, binary file upload must be reported as requiring the original file to be attached/reselected by the user. A textual file value may only be supported under a documented UTF-8 interpretation and must be tested byte-for-byte.
- Reject values that cannot be represented safely by the pinned encoder's semicolon-delimited upload expression; do not silently truncate or alter file names, paths, MIME types, or form fields.

## Required tests before acceptance

- Native converter still produces the expected testcase for the selected HAR request.
- Adapter adds `request.upload` while preserving URL, method, headers other than generated multipart Content-Type, query, validators, and unrelated request fields.
- A local HTTP capture proves the actual multipart boundary, text field, field name, filename, MIME type, and file bytes.
- Missing file content produces an explicit incomplete/unsupported diagnostic and no empty upload artifact.
- Unsafe filename/value and repeated-field cases fail closed with actionable diagnostics.
- Multiple selected HAR entries retain source order and are mapped to the correct generated testcase.
- Asset cleanup is verified on success, native conversion failure, adapter failure, scheduling failure, cancellation, and application shutdown.
- Existing JSON, URL-encoded, plain-text HAR conversions and non-HAR conversions remain unchanged.

## Implementation and acceptance status

The Harness post-conversion adapter is now implemented in `apps/workbench/src/har-multipart-adapter.mjs` and wired into the Workbench HAR conversion lifecycle:

- Native `hrp convert` remains the converter; the adapter runs only after a successful native conversion.
- It supports non-empty UTF-8 textual file values and ordinary text fields, maps them into `request.upload`, and removes stale multipart Content-Type/Content-Length headers so HttpRunner generates the boundary. Because the pinned HttpRunner multipart parser splits values on semicolons, treats equals signs as options, treats leading `@` as a file path, and strips surrounding quotes, text fields containing those reserved forms are rejected rather than silently altered.
- It rejects missing file content, binary MIME types without a verified encoding contract, duplicate field names, and values/filenames that cannot be safely represented by the pinned upload expression.
- The pinned `request.upload` schema is a map, so it cannot guarantee original multipart part ordering. Repeated field names are rejected; APIs that depend on part order remain outside the adapter acceptance boundary.
- Per-run file assets are stored in a private temporary directory and removed through the run cleanup lifecycle, including failed conversion, adapter failure, queued cancellation, and normal completion.
- Request identity validation compares method, origin, pathname, and query parameters (including native `request.params`) before injecting upload data; a mismatch fails closed.
- The pinned native HAR converter retains the original query string in `request.url` and also copies query parameters into `request.params`. The adapter now validates these as duplicate representations of the same query rather than concatenating them; if the two generated representations disagree, adaptation fails closed. Regression tests cover both matching and conflicting representations.
- The HTTP route cleanup test verifies that both the selected temporary HAR archive and the multipart upload asset directory are removed when command scheduling fails synchronously.
- Unit tests cover YAML and JSON testcase adaptation, file-byte materialization, upload mapping, preservation of unrelated request fields, missing/binary content, duplicate fields, unsafe tokens, path/query identity mismatch, repeated identical URLs mapped in source order, and non-multipart no-op behavior.
- The native integration fixture now retains the negative upstream guard and adds executions after YAML and JSON adapter application to verify generated multipart requests on the local HTTP wire.

This is an implementation milestone, **not yet runtime acceptance**. The new unit tests and real-engine wire fixture have not been executed in a complete checkout/CI on this branch. Binary uploads and HAR exports that omit file bytes remain unsupported; the adapter does not claim to restore them.

## Cleanup lifecycle review (2026-12-29)

The current implementation was reviewed against the Workbench route, scheduler, and run-finalization code:

- **Synchronous scheduling rejection:** `startCommand()` calls `runScheduler.enqueue()` before returning a run. If enqueue throws (for example, the scheduler is closed), the HAR route still owns the temporary HAR path and adapter directory; its catch handler removes both before returning the error response. The route regression test covers this path.
- **Queued cancellation:** `runScheduler.cancel()` removes the queued entry and returns its run object. The HTTP cancellation handler marks it cancelled and awaits `finishRun()`, which removes both registered cleanup paths and directories.
- **Application shutdown:** `runScheduler.close()` returns queued runs. Shutdown marks each cancelled and awaits `finishRun()` for each before waiting for the active run to settle.
- **Active cancellation / execution failure:** the active run's abort signal is propagated to engine execution. The execution catch path calls `finishRun()`; this also covers an exception thrown by the post-conversion adapter's `afterExecute()`.
- **Normal completion:** the success path calls `finishRun()` after the post-conversion adapter completes.

The scheduler unit tests cover closed-scheduler rejection, queued cancellation, shutdown cancellation, and shutdown immediately after enqueue. The HAR route tests cover synchronous scheduling failure and registration of both cleanup resources. These tests have been inspected but **not executed in a complete checkout during this review**. The active-cancellation, adapter-throw, and full server lifecycle paths still need executable integration coverage before runtime acceptance. This review is code-path evidence, not proof that cleanup succeeds under every runtime failure mode.
