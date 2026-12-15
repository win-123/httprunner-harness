#!/usr/bin/env python3
import json
import subprocess
import sys

helper = sys.argv[1]


def query(pid, identity):
    request = {
        "protocolVersion": 1,
        "operation": "query-process-identity",
        "platform": "darwin",
        "pid": pid,
        "expectedStartIdentity": identity,
    }
    result = subprocess.run(
        [helper], input=json.dumps(request, separators=(",", ":")) + "\n", text=True, capture_output=True
    )
    if result.returncode != 0:
        raise AssertionError(f"helper exited {result.returncode}: {result.stderr}")
    return json.loads(result.stdout)


# Run one helper as a live target and query it through a second helper process.
target = subprocess.Popen(
    [helper, "--self-test"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
    stderr=subprocess.PIPE, text=True, bufsize=1
)
try:
    target_line = target.stdout.readline()
    if not target_line:
        raise AssertionError(f"live target failed to report identity: {target.stderr.read()}")
    target_identity = json.loads(target_line)
    pid = target_identity["pid"]
    identity = target_identity["expectedStartIdentity"]

    capture_request = {
        "protocolVersion": 1,
        "operation": "capture-process-identity",
        "platform": "darwin",
        "pid": pid,
    }
    captured_result = subprocess.run(
        [helper], input=json.dumps(capture_request, separators=(",", ":")) + "\\n",
        text=True, capture_output=True
    )
    if captured_result.returncode != 0:
        raise AssertionError(f"capture helper exited {captured_result.returncode}: {captured_result.stderr}")
    captured = json.loads(captured_result.stdout)
    if captured.get("protocolVersion") != 1 or captured.get("status") != "CAPTURED" or captured.get("startIdentity") != identity:
        raise AssertionError(f"capture operation returned unexpected identity: {captured}")

    live = query(pid, identity)
    if live.get("status") != "ALIVE_MATCH":
        raise AssertionError(f"live process did not match: {live}")

    prefix, seconds, micros = identity.split(":")
    mismatch = query(pid, f"{prefix}:{int(seconds) + 1}:{micros}")
    if mismatch.get("status") != "DEAD":
        raise AssertionError(f"start-time mismatch was not DEAD: {mismatch}")
finally:
    target.terminate()
    target.wait(timeout=5)

# The target has been reaped; the kernel must now report it as absent.
dead = query(pid, identity)
if dead.get("status") != "DEAD":
    raise AssertionError(f"confirmed exited process was not DEAD: {dead}")

invalid = subprocess.run(
    [helper], input='{"protocolVersion":1}\n', text=True, capture_output=True
)
if invalid.returncode != 2:
    raise SystemExit(f"invalid request returned {invalid.returncode}, expected 2")
try:
    payload = json.loads(invalid.stdout)
except json.JSONDecodeError as exc:
    raise SystemExit(f"invalid response JSON: {exc}")
if payload.get("status") != "UNKNOWN":
    raise SystemExit(f"invalid request was not fail-closed: {payload}")

print("macOS process identity live-match, mismatch, exited-process, and fail-closed tests passed")
