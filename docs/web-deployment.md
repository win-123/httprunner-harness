# Web workbench deployment

The workbench is a Node.js web application with a local HttpRunner runtime manager. It is not a static-only site: the Node process must remain running on the machine that owns the test workspace and executes HttpRunner.

## Requirements

- Node.js 20 or newer
- npm 10 or newer
- Network access to install dependencies and, when needed, download the managed HttpRunner runtime

## Start the workbench

On the machine that contains the test project:

```bash
git clone https://github.com/win-123/httprunner-harness.git
cd httprunner-harness
npm ci
HTTPRUNNER_HARNESS_WORKSPACE=/absolute/path/to/your/project npm run workbench
```

The server binds to `127.0.0.1:4317` by default. Open `http://127.0.0.1:4317` on that same machine.

Useful environment variables:

- `HTTPRUNNER_HARNESS_WORKSPACE`: project directory used for testcase and report discovery.
- `HTTPRUNNER_HARNESS_PORT`: local listening port (default `4317`).
- `HTTPRUNNER_HARNESS_DATA_DIR`: persistent run history, snapshots, and UIXT data directory.

## Access it from another computer (SSH tunnel)

The supported remote-access path keeps the application bound to loopback and forwards the port over SSH.

On your client computer, run:

```bash
ssh -N -L 4317:127.0.0.1:4317 your-user@your-workbench-host
```

Keep that SSH session open, then browse to `http://127.0.0.1:4317` on your client computer. If the workbench uses a different local port, replace both occurrences of `4317` consistently.

Use SSH key authentication and restrict SSH access to trusted users. Do not expose port 4317 directly to a LAN or the public internet.

## Health check

The local liveness endpoint is:

```bash
curl --fail http://127.0.0.1:4317/api/health
```

It returns a minimal JSON response with `status`, service name, and timestamp. It does not claim that the managed HttpRunner runtime or a physical mobile device is ready; those capabilities have separate runtime/device status checks in the workbench.

## Security boundary

- The server intentionally binds to localhost by default.
- Requests are restricted to localhost Host/Origin values.
- Direct LAN/public binding and reverse-proxy hosting are not supported by the current request guard.
- Do not work around this restriction by changing the bind host or disabling the request guard. A future authenticated remote-deployment mode must add TLS, authentication, trusted-proxy handling, Origin/CSRF protection, and explicit deployment tests before it is enabled.
