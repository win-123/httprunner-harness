import { spawnSync } from "node:child_process";
import process from "node:process";

function run(command, args, { capture = false } = {}) {
  const result = spawnSync(command, args, {
    encoding: capture ? "utf8" : undefined,
    stdio: capture ? "pipe" : "inherit",
    shell: process.platform === "win32" && /^(npm|npm\.cmd)$/.test(command),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = capture ? result.stderr?.trim() : "";
    throw new Error(detail || `Command failed (${result.status}): ${command} ${args.join(" ")}`);
  }
  return capture ? result.stdout.trim() : "";
}

function git(args, options) {
  return run("git", args, options);
}

function isSensitive(path) {
  const normalized = path.replaceAll("\\", "/");
  const base = normalized.split("/").at(-1);
  if (/^\.env(?:\.local|\.production|\.development|\.test)?$/i.test(base)) return true;
  if (/^(?:\.env\.(?!example$|sample$|template$).+)$/i.test(base)) return true;
  if (/^(?:credentials?|secrets?)(?:\.[^.]+)?$/i.test(base)) return true;
  if (/\.(?:pem|key|p12|pfx|keystore)$/i.test(base)) return true;
  if (/^id_(?:rsa|ed25519)$/i.test(base)) return true;
  return false;
}

const branch = git(["branch", "--show-current"], { capture: true });
if (!branch || ["main", "master"].includes(branch)) {
  throw new Error("Refusing automatic commits on main/master. Switch to a feature branch.");
}

const remote = git(["remote"], { capture: true }).split("\n");
if (!remote.includes("origin")) {
  throw new Error("Remote 'origin' is not configured. Add the GitHub remote before committing.");
}

const status = git(["status", "--porcelain=v1"], { capture: true });
if (!status) {
  console.log("Working tree is clean; nothing to commit.");
  process.exit(0);
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
console.log("[auto-commit] Running workspace checks...");
run(npm, ["run", "check"]);
console.log("[auto-commit] Running test suite...");
run(npm, ["test"]);

console.log("[auto-commit] Staging changes...");
git(["add", "-A"]);

const staged = git(["diff", "--cached", "--name-only", "-z"], { capture: true })
  .split("\0")
  .filter(Boolean);
if (staged.length === 0) {
  console.log("No staged changes to commit.");
  process.exit(0);
}

const sensitive = staged.filter(isSensitive);
if (sensitive.length) {
  git(["reset", "--quiet", "--", ...sensitive]);
  throw new Error(
    `Refusing to commit sensitive files. Sensitive paths were unstaged; other staged changes and working files were preserved: ${sensitive.join(", ")}`,
  );
}

git(["diff", "--cached", "--check"]);
const message = process.env.COMMIT_MESSAGE?.trim() || "chore: automated checkpoint";
console.log(`[auto-commit] Creating commit on ${branch}...`);
git(["commit", "-m", message]);

console.log(`[auto-commit] Pushing commit to origin/${branch}...`);
try {
  git(["push", "-u", "origin", branch]);
} catch (error) {
  console.error("[auto-commit] Push failed. Your local commit is preserved; no reset or force-push was performed.");
  console.error(`[auto-commit] After resolving network/authentication issues, retry with: git push -u origin ${branch}`);
  throw error;
}

const commit = git(["rev-parse", "--short", "HEAD"], { capture: true });
console.log(`[auto-commit] Success: ${commit} pushed to origin/${branch}.`);
