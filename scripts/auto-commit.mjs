import { spawnSync } from "node:child_process";
import process from "node:process";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: process.platform === "win32" && command === "npm",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${command} ${args.join(" ")}`);
  }
}

function capture(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || `${command} failed`);
  return result.stdout.trim();
}

const branch = capture("git", ["branch", "--show-current"]);
if (!branch || branch === "main" || branch === "master") {
  throw new Error("Automatic commits are allowed only on a named feature branch, never main/master.");
}

const status = capture("git", ["status", "--porcelain"]);
if (!status) {
  console.log("No changes to commit.");
  process.exit(0);
}

const sensitive = status.split("\n").map(line => line.slice(3)).filter(file =>
  /(^|\/)(\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx)|credentials(?:\..*)?|secrets?(?:\..*)?)$/i.test(file)
  || /(^|\/)id_(?:rsa|ed25519)$/i.test(file)
);
if (sensitive.length) {
  throw new Error(`Refusing to commit potentially sensitive files: ${sensitive.join(", ")}`);
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
run(npm, ["run", "check"]);
run(npm, ["test"]);

run("git", ["add", "-A"]);
if (capture("git", ["diff", "--cached", "--name-only"]) === "") {
  console.log("No staged changes to commit.");
  process.exit(0);
}

const message = process.env.COMMIT_MESSAGE?.trim() || "chore: automated checkpoint";
run("git", ["commit", "-m", message]);
run("git", ["push", "-u", "origin", branch]);
console.log(`Committed and pushed to origin/${branch}.`);
