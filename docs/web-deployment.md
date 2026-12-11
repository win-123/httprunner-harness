# Web workbench deployment

The workbench is a Node.js web application with a local HttpRunner runtime manager. The Node process must remain running on the machine that owns the test workspace and executes HttpRunner.

## Requirements

- Node.js 20 or newer
- npm 10 or newer
- Install dependencies once with `npm ci`

## Start, inspect, and stop

Configure the project directory if it is not the current directory:

```bash
export HTTPRUNNER_HARNESS_WORKSPACE=/absolute/path/to/your/project
npm run workbench:check
npm run workbench:start
npm run workbench:status
```

Open http://127.0.0.1:4317 on the workbench machine. Stop it with:

```bash
npm run workbench:stop
```

The service commands manage a detached Node process, write logs to the persistent data directory, and store a PID file there. The preflight checks Node.js, workspace, server entry, installed dependencies, and port availability.

Useful environment variables:

- HTTPRUNNER_HARNESS_WORKSPACE: project directory used for testcase and report discovery.
- HTTPRUNNER_HARNESS_PORT: local listening port (default 4317).
- HTTPRUNNER_HARNESS_DATA_DIR: persistent run history, snapshots, UIXT data, service PID, and log directory.

Default persistent data directory:
- Windows: %APPDATA%/HttpRunner Harness
- macOS: ~/Library/Application Support/HttpRunner Harness
- Linux: $XDG_DATA_HOME/httprunner-harness or ~/.local/share/httprunner-harness

## Health check

workbench:status checks the local /api/health endpoint. The endpoint reports service liveness only; it does not assert that the HttpRunner runtime or a physical mobile device is ready.

## Access from another computer

The supported remote-access path keeps the service bound to loopback and forwards the port over SSH. On the client:

```bash
ssh -N -L 4317:127.0.0.1:4317 your-user@your-workbench-host
```

Keep the SSH session open and browse to http://127.0.0.1:4317 on the client. Use SSH key authentication and restrict SSH access to trusted users.

## Security boundary

- The server intentionally binds to localhost by default.
- Requests are restricted to localhost Host/Origin values.
- Direct LAN/public binding and reverse-proxy hosting are not supported by the current request guard.
- Do not disable the request guard or expose port 4317 directly. Authenticated remote deployment requires TLS, authentication, trusted-proxy handling, Origin/CSRF protection, and dedicated tests.
