export function summarizeReport(relativePath, fileStat, sha256 = null) {
  return {
    path: relativePath.split(/[\\/]/).join("/"),
    size: fileStat.size,
    modifiedAt: fileStat.mtime.toISOString(),
    ...(typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256) ? { sha256 } : {}),
  };
}

export function associateRunReports(before = [], after = []) {
  const previous = new Map(before.map(report => [report.path, report]));
  return after.filter(report => {
    const old = previous.get(report.path);
    if (!old) return true;
    // Prefer content identity so same-size rewrites with coarse/equal mtimes are detected.
    if (typeof old.sha256 === "string" && typeof report.sha256 === "string") return old.sha256 !== report.sha256;
    return old.size !== report.size || old.modifiedAt !== report.modifiedAt;
  }).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}
