# Managed Python runtime

The runtime package now exposes a Python runtime installer for Windows/macOS x64 and ARM64. It reuses the immutable CPython 3.11.18 artifact pins in `python-runtime.mjs`, checks download size and SHA-256 before extraction, validates the interpreter version, creates an app-private virtual environment, and installs `funppy==0.4.3`.

CPython is stored under `<appDataDir>/runtime/python-runtime/3.11.18`; the plugin environment is stored under `<appDataDir>/runtime/python-venv`. The managed interpreter directory can be prepended to a child-process PATH without discarding the existing PATH.

**Integration status:** this round adds the installer API and isolated installer tests. The desktop/workbench HttpRunner execution service is not yet wired to initialize this manager before Python-plugin test runs, and the existing HttpRunner process launch path does not yet inject the managed Python environment. A clean-machine end-to-end `debugtalk.py` run is therefore not yet claimed.

The pinned `funppy` version follows HttpRunner's documented setup output. The archive layout follows python-build-standalone's `install_only` convention, with the installation rooted under `python/`.
