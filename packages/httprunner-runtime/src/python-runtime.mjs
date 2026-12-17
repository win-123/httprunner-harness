const PYTHON_RELEASE = "20261215";
const PYTHON_VERSION = "3.11.18";
const PYTHON_RELEASE_URL = "https://github.com/astral-sh/python-build-standalone/releases/tag/20261215";

export const PYTHON_RUNTIME_MANIFEST = Object.freeze({
  schemaVersion: 1,
  product: "httprunner-harness",
  runtime: "CPython",
  version: PYTHON_VERSION,
  upstream: "astral-sh/python-build-standalone",
  release: PYTHON_RELEASE,
  releaseUrl: PYTHON_RELEASE_URL,
  artifacts: Object.freeze({
    "darwin-x64": Object.freeze({
      url: "https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.11.18%2B20261215-x86_64-apple-darwin-install_only.tar.gz",
      sha256: "7131faaefc67e6ac91fe6358c332997b1978e8bffc4d7f876f6c4cc9405b9be3",
      size: 24366721,
      fileName: "cpython-3.11.18+20261215-x86_64-apple-darwin-install_only.tar.gz",
    }),
    "darwin-arm64": Object.freeze({
      url: "https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.11.18%2B20261215-aarch64-apple-darwin-install_only.tar.gz",
      sha256: "d9fcb9ccd4e3bc66bc775bdf595789bc5bd1a12716d2742a0f071e7f8502446f",
      size: 24648928,
      fileName: "cpython-3.11.18+20261215-aarch64-apple-darwin-install_only.tar.gz",
    }),
    "win32-x64": Object.freeze({
      url: "https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.11.18%2B20261215-x86_64-pc-windows-msvc-install_only.tar.gz",
      sha256: "5a58e2f6b1dae96d8c6494b9d6452ef428498a6513a6097a157a6569f7aeb489",
      size: 49197934,
      fileName: "cpython-3.11.18+20261215-x86_64-pc-windows-msvc-install_only.tar.gz",
    }),
    "win32-arm64": Object.freeze({
      url: "https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.11.18%2B20261215-aarch64-pc-windows-msvc-install_only.tar.gz",
      sha256: "602f6cc250c8378b4cf9a28f9a85bbad05d16485121551c5ebbd1648f123f20a",
      size: 46418720,
      fileName: "cpython-3.11.18+20261215-aarch64-pc-windows-msvc-install_only.tar.gz",
    }),
  }),
});

export function validatePythonRuntimeManifest(manifest) {
  if (!manifest || manifest.schemaVersion !== 1 ||
      manifest.product !== "httprunner-harness" || manifest.runtime !== "CPython" ||
      typeof manifest.version !== "string" || !/^3\.11\.\d+$/.test(manifest.version) ||
      typeof manifest.release !== "string" || !/^\d{8}$/.test(manifest.release) ||
      typeof manifest.upstream !== "string" || !manifest.upstream ||
      typeof manifest.releaseUrl !== "string" || new URL(manifest.releaseUrl).protocol !== "https:" ||
      !manifest.artifacts || typeof manifest.artifacts !== "object" || Array.isArray(manifest.artifacts)) {
    throw new Error("Invalid managed Python runtime manifest.");
  }
  const targets = ["darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"];
  for (const target of targets) {
    const artifact = manifest.artifacts[target];
    const expectedPlatform = target.startsWith("win32-") ? "pc-windows-msvc" : "apple-darwin";
    const expectedArch = target.endsWith("-arm64") ? "aarch64" : "x86_64";
    if (!artifact || typeof artifact.url !== "string" || new URL(artifact.url).protocol !== "https:" || new URL(artifact.url).hostname !== "github.com" ||
        new URL(artifact.url).username || new URL(artifact.url).password ||
        decodeURIComponent(new URL(artifact.url).pathname.split("/").pop() || "") !== `cpython-${manifest.version}+${manifest.release}-${expectedArch}-${expectedPlatform}-install_only.tar.gz` ||
        typeof artifact.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(artifact.sha256) ||
        !Number.isSafeInteger(artifact.size) || artifact.size < 1024 * 1024 || artifact.size > 256 * 1024 * 1024 ||
        typeof artifact.fileName !== "string" || artifact.fileName.includes("/") || artifact.fileName.includes("\\") ||
        !artifact.fileName.endsWith(".tar.gz")) {
      throw new Error(`Invalid managed Python runtime artifact for ${target}.`);
    }
  }
  if (Object.keys(manifest.artifacts).some(target => !targets.includes(target))) {
    throw new Error("Managed Python runtime manifest contains an unsupported target.");
  }
  return manifest;
}

export function getPythonRuntimeArtifact(platform, arch, manifest = PYTHON_RUNTIME_MANIFEST) {
  validatePythonRuntimeManifest(manifest);
  const target = `${platform}-${arch}`;
  const artifact = manifest.artifacts[target];
  if (!artifact) throw new Error(`No managed Python runtime published for ${target}.`);
  return { target, ...artifact, version: manifest.version, release: manifest.release };
}
