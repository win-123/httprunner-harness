# Managed Python runtime

The runtime package exposes a managed CPython 3.11.18 installer for Windows/macOS x64 and ARM64. It downloads immutable, pinned `python-build-standalone` artifacts, verifies their exact size and SHA-256 before extraction, validates the interpreter version, creates an app-private virtual environment, and installs the pinned `funppy==0.4.3` package.

CPython is stored under `<appDataDir>/runtime/python-runtime/3.11.18`; the plugin environment is stored under `<appDataDir>/runtime/python-venv`. Installation is serialized with an exclusive cross-process lock. The managed interpreter directory is prepended to the child-process `PATH` without discarding the existing `PATH`.

## Workbench integration

The Workbench creates one `PythonRuntimeManager` rooted in its application data directory and injects it into `HttpRunnerEngineService`. Python is initialized only for Python-dependent commands (`build`, `pytest`, and `startproject`) or when the selected testcase resolves to a Python `debugtalk.py` plugin. Ordinary YAML/JSON API testcase `run` commands execute through the Go runtime without initializing Python, adding Python to `PATH`, or passing `--venv`. When `debugtalk.py` is present, the engine initializes the managed interpreter, selects an installed project dependency environment when available, and passes the selected environment through HttpRunner's `--venv` option.

## How the Go engine runs `debugtalk.py`

The Go engine does not interpret Python source. HttpRunner's Go-side plugin loader detects `debugtalk.py`, prepares the plugin entrypoint, ensures the selected Python virtual environment has `funppy`, and starts the plugin with that environment's Python interpreter. The Python plugin registers its custom functions with `funppy.register()` and serves them over the HashiCorp go-plugin gRPC protocol. The Go process calls those functions through the RPC client and receives their return values or errors; HTTP requests, assertions, scheduling, and reporting remain in the Go runner.

The Workbench's plugin detection starts at the selected testcase directory and walks upward to the workspace root, matching HttpRunner's plugin lookup boundary and native-plugin precedence. The Workbench's `--venv` selection supplies the interpreter/dependency environment to this upstream plugin path. It does not make Python a dependency of ordinary Go testcase execution. If a project is detected as requiring `debugtalk.py` but no managed or explicitly supplied Python runtime is available, the engine now fails before spawning HRP rather than silently running without its custom functions.

This is implementation wiring, not yet a clean-machine compatibility sign-off. The real-engine acceptance test covers JSON/YAML API flows and a project-root `debugtalk.py` custom function when the signed HttpRunner runtime manifest is configured. A completed, passing Windows and macOS clean-machine run is still required before claiming that Python plugins work reliably without a system Python installation.

The runtime installer unit tests use injected download, extraction, and process adapters; those tests do not substitute for downloading and running the actual pinned artifacts on every supported platform.


## Project dependency inspection

The Workbench exposes `GET /api/workspace/python-dependencies` to inspect the workspace-root `requirements.txt`. An optional `path` query parameter selects another workspace-relative requirements file, for example `/api/workspace/python-dependencies?path=service/requirements.txt`.

The endpoint returns the parsed package specifiers, file SHA-256, and whether project dependencies are present. It rejects pip options, direct URLs, local paths, editable installs, nested requirement includes, symlinks, invalid UTF-8, files larger than 256 KiB, and more than 500 entries. Inspection does not invoke pip or install packages. Installation is a separate, explicit user action through the Workbench dependency panel or install API.


## Project-isolated dependency environments (implementation stage)

The runtime package now provides `ProjectPythonEnvironmentManager`. It installs an inspected requirements file into a project-specific virtual environment under `<appDataDir>/runtime/project-python-envs/<project-id>/<requirements-sha256>`. The project identity is derived from its canonical workspace path, and the dependency-file digest makes each reviewed dependency set immutable and independently addressable.

Installation requires the SHA-256 returned by the inspection step. If the file changes after review, installation is rejected and must be reviewed again. The manager creates a staging virtual environment, installs only the parsed package specifiers through an argument-array pip invocation (no shell), and publishes the environment only after pip succeeds. A failed installation removes the staging directory and does not replace an existing environment. A matching already-published environment is reused.

The Workbench install API and review/confirmation panel are now connected. The manager serializes same-process installs and uses an atomic lock directory with process-owner metadata for cross-process installs. A lock left by a terminated process is reclaimed by atomically renaming the stale lock directory. Environment removal/retention policy and clean Windows/macOS package installation acceptance remain incomplete.


## Workbench project dependency installation and execution selection

The Workbench now exposes an explicit install action:

- Inspect: `GET /api/workspace/python-dependencies`
- Install after review: `POST /api/workspace/python-dependencies/install` with JSON `{"path":"requirements.txt","expectedSha256":"<sha256 from inspection>"}`

The POST handler uses the managed Python runtime and requires the exact digest returned by inspection. A changed file returns HTTP 409 and must be inspected again. The project environment includes the pinned `funppy==0.4.3` runtime dependency plus the inspected project requirements. In packaged builds, the plugin bridge is installed first from the verified bundled offline wheelhouse; only the project's own requirements may use the configured package index.

For `run`, `pytest`, and `startproject`, the engine asks the project environment resolver for the current workspace's requirements digest. If a matching installed environment exists, HttpRunner receives that project's venv through `--venv`; otherwise it falls back to the application-managed Python venv. The resolver does not install packages implicitly.

The Workbench now includes a dependency review/install panel that displays parsed package specifiers and the reviewed SHA-256, then requires explicit confirmation before installation. A separate environment-status action reports whether subsequent HttpRunner commands will select the matching project environment or fall back to the application-managed environment. Cross-process installation locking is enabled; environment removal/retention policy and clean Windows/macOS package installation acceptance remain outstanding.

The current environment can also be queried through `GET /api/workspace/python-dependencies/environment`. The response identifies `source: project` and the selected environment path when a matching project environment exists, otherwise it explicitly reports the application-managed fallback.


## Project environment inventory and cleanup

The runtime manager exposes `list(projectRoot, relativePath)` to enumerate only valid, complete project environments whose directory names are SHA-256 digests. It marks the environment matching the currently reviewed requirements file. `cleanup(projectRoot, { keep, relativePath })` is an explicit maintenance operation: it retains the newest requested number of valid environments and always retains the current requirements digest. It validates directory types and serializes each removal against an installer using the same cross-process lock.

The Workbench exposes `GET /api/workspace/python-dependencies/environments` and `POST /api/workspace/python-dependencies/cleanup`. These status and inventory requests, as well as cleanup, inspect or maintain existing files without initializing CPython. The bundled interpreter is bootstrapped only for an actual Python-dependent HttpRunner operation or an explicitly confirmed dependency installation. Cleanup is refused with HTTP 409 while this Workbench has queued or running HttpRunner runs. The UI requires confirmation and defaults to retaining two recent versions plus the current dependency version. Users should also ensure no other application process is actively using an old environment before cleanup; the manager cannot reliably discover external processes that may have launched Python independently.


## Execution runtime observability

Python plugin commands now attach a structured runtime descriptor to the running-state event: command, working directory, selected Python executable, virtual-environment directory, and source (`project` or `application-managed`). The Workbench displays the selected source and executable in the live execution log. The testcase Run action is routed through `executeCommand("run", ...)`. Python initialization is conditional: a selected testcase whose nearest HttpRunner plugin is `debugtalk.py` activates the managed Python runtime and project-environment selection; a plain YAML/JSON API project stays on the Go-only path.
