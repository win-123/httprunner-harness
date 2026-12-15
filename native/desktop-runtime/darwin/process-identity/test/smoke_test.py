#!/usr/bin/env python3
import json
import subprocess
import sys

helper = sys.argv[1]
self_test = subprocess.run([helper, "--self-test"], text=True, capture_output=True)
if self_test.returncode != 0 or "self-test passed" not in self_test.stdout:
    raise SystemExit(f"native self-test failed: {self_test.stdout}{self_test.stderr}")

invalid = subprocess.run([helper], input='{"protocolVersion":1}\n', text=True, capture_output=True)
if invalid.returncode != 2:
    raise SystemExit(f"invalid request returned {invalid.returncode}, expected 2")
try:
    payload = json.loads(invalid.stdout)
except json.JSONDecodeError as exc:
    raise SystemExit(f"invalid response JSON: {exc}")
if payload.get("status") != "UNKNOWN":
    raise SystemExit(f"invalid request was not fail-closed: {payload}")

print("macOS process identity protocol smoke tests passed")
