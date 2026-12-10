import assert from "node:assert/strict";
import test from "node:test";
import { waitForArtifact } from "./wait-for-actions-artifact.mjs";

const base = {
  repository: "owner/repo",
  runId: "123",
  artifactName: "source-bundle",
  token: "test-token",
  sleep: async () => {},
};

test("returns the matching non-expired artifact", async () => {
  const artifact = { id: 7, name: "source-bundle", expired: false };
  const result = await waitForArtifact({
    ...base,
    fetchImpl: async () => ({ ok: true, json: async () => ({ artifacts: [artifact] }) }),
  });
  assert.equal(result, artifact);
});

test("retries until the artifact becomes visible", async () => {
  let calls = 0;
  const result = await waitForArtifact({
    ...base,
    attempts: 3,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ artifacts: ++calls === 1 ? [] : [{ id: 8, name: "source-bundle" }] }),
    }),
  });
  assert.equal(result.id, 8);
  assert.equal(calls, 2);
});

test("does not accept expired or differently named artifacts", async () => {
  await assert.rejects(waitForArtifact({
    ...base,
    attempts: 1,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ artifacts: [
        { id: 1, name: "source-bundle", expired: true },
        { id: 2, name: "other" },
      ] }),
    }),
  }), /was not visible/);
});

test("fails immediately on permission errors", async () => {
  await assert.rejects(waitForArtifact({
    ...base,
    fetchImpl: async () => ({ ok: false, status: 403 }),
  }), /HTTP 403/);
});
