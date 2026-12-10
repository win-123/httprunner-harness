import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_ATTEMPTS = 15;
const DEFAULT_INTERVAL_MS = 2_000;

export async function waitForArtifact({
  apiUrl = "https://api.github.com",
  repository,
  runId,
  artifactName,
  token,
  fetchImpl = fetch,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  attempts = DEFAULT_ATTEMPTS,
  intervalMs = DEFAULT_INTERVAL_MS,
}) {
  if (!repository || !runId || !artifactName || !token) {
    throw new Error("Repository, run ID, artifact name, and GitHub token are required.");
  }
  const endpoint = `${apiUrl.replace(/\/$/, "")}/repos/${repository}/actions/runs/${runId}/artifacts?per_page=100`;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
        signal: AbortSignal.timeout(8_000),
      });
    } catch (error) {
      if (attempt === attempts) {
        throw new Error(`Unable to query Actions artifacts: ${error.message}`);
      }
      await sleep(intervalMs);
      continue;
    }
    if (!response.ok) {
      if (response.status >= 500 && attempt < attempts) {
        await sleep(intervalMs);
        continue;
      }
      throw new Error(`Actions artifact API returned HTTP ${response.status}.`);
    }
    const payload = await response.json();
    const artifact = payload.artifacts?.find(item =>
      item.name === artifactName && item.expired !== true);
    if (artifact) return artifact;
    if (attempt < attempts) await sleep(intervalMs);
  }
  throw new Error(`Artifact "${artifactName}" was not visible after ${attempts} attempts.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const repository = process.env.GITHUB_REPOSITORY;
  const runId = process.env.GITHUB_RUN_ID;
  const artifactName = process.env.SOURCE_ARTIFACT_NAME;
  const token = process.env.GITHUB_TOKEN;
  const apiUrl = process.env.GITHUB_API_URL || "https://api.github.com";
  const artifact = await waitForArtifact({ apiUrl, repository, runId, artifactName, token });
  console.log(`Actions artifact is available: ${artifact.name} (ID ${artifact.id}).`);
}
