# Managed Python runtime

The runtime package exposes a managed CPython 3.11.18 installer for Windows/macOS x64 and ARM64. It downloads immutable, pinned `python-build-standalone` artifacts, verifies their exact size and SHA-256 before extraction, validates the interpreter version, creates an app-private virtual environment, and installs the pinned `funppy==0.4.3` package.

CPython is stored under `<appDataDir>/runtime/python-runtime/3.11.18`; the plugin environment is stored under `<appDataDir>/runtime/python-venv`. Installation is serialized with an exclusive cross-process lock. The managed interpreter directory is prepended to the child-process `PATH` without discarding the existing `PATH`.

## Workbench integration

The Workbench creates one `PythonRuntimeManager` rooted in its application data directory and injects it into `HttpRunnerEngineService`. Before `run`, `pytest`, and `scaffold`, the engine initializes the managed Python runtime, adds its executable directory to the child-process `PATH`, sets `HTTPRUNNER_MANAGED_PYTHON`, and passes the managed virtual environment through HttpRunner's `--venv` option.

This is implementation wiring, not yet a clean-machine compatibility sign-off. The real-engine acceptance test covers JSON/YAML API flows and a project-root `debugtalk.py` custom function when the signed HttpRunner runtime manifest is configured. A completed, passing Windows and macOS clean-machine run is still required before claiming that Python plugins work reliably without a system Python installation.

The runtime installer unit tests use injected download, extraction, and process adapters; those tests do not substitute for downloading and running the actual pinned artifacts on every supported platform.


## Project dependency inspection

The Workbench exposes `GET /api/workspace/python-dependencies` to inspect the workspace-root `requirements.txt`. An optional `path` query parameter selects another workspace-relative requirements file, for example `/api/workspace/python-dependencies?path=service/requirements.txt`.

The endpoint returns the parsed package specifiers, file SHA-256, and whether project dependencies are present. It rejects pip options, direct URLs, local paths, editable installs, nested requirement includes, symlinks, invalid UTF-8, files larger than 256 KiB, and more than 500 entries. This endpoint is inspection-only: it does not invoke pip or install packages. Project-specific isolated environment creation and explicit installation approval remain future work.


## Project-isolated dependency environments (implementation stage)

The runtime package now provides `ProjectPythonEnvironmentManager`. It installs an inspected requirements file into a project-specific virtual environment under `<appDataDir>/runtime/project-python-envs/<project-id>/<requirements-sha256>`. The project identity is derived from its canonical workspace path, and the dependency-file digest makes each reviewed dependency set immutable and independently addressable.

Installation requires the SHA-256 returned by the inspection step. If the file changes after review, installation is rejected and must be reviewed again. The manager creates a staging virtual environment, installs only the parsed package specifiers through an argument-array pip invocation (no shell), and publishes the environment only after pip succeeds. A failed installation removes the staging directory and does not replace an existing environment. A matching already-published environment is reused.

This is the runtime-manager foundation only. The Workbench confirmation UI/API, automatic selection of a project's environment for every run/workflow, environment removal/retention policy, and clean Windows/macOS package installation acceptance are not yet complete. Do not treat the presence of this manager as end-to-end project dependency support.


## Workbench project dependency installation and execution selection

The Workbench now exposes an explicit install action:

- Inspect: `GET /api/workspace/python-dependencies`
- Install after review: `POST /api/workspace/python-dependencies/install` with JSON `{"path":"requirements.txt","expectedSha256":"<sha256 from inspection>"}`

The POST handler uses the managed Python runtime and requires the exact digest returned by inspection. A changed file returns HTTP 409 and must be inspected again. The project environment includes the pinned `funppy==0.4.3` runtime dependency plus the inspected project requirements.

For `run`, `pytest`, and `startproject`, the engine asks the project environment resolver for the current workspace's requirements digest. If a matching installed environment exists, HttpRunner receives that project's venv through `--venv`; otherwise it falls back to the application-managed Python venv. The resolver does not install packages implicitly.

This is an API-level integration, not yet a finished visual confirmation workflow. The UI still needs a dependency review/install panel, and the project environment manager still needs robust concurrent-install locking, lifecycle/cleanup policy, and end-to-end acceptance on clean Windows/macOS machines.
