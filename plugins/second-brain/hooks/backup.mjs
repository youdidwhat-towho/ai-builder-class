#!/usr/bin/env node
// Backup. Runs nightly after reflection and puts the vault somewhere that
// is not this laptop.
//
// A second brain that lives on one disk is one spilled coffee from gone,
// and the person least able to rebuild it is the person who needed it
// most. So every night: commit whatever changed, and push it if there is
// anywhere to push to.
//
// Three honest states. The morning check-in and /doctor both say which
// one you are in, because a backup nobody can see the status of is a
// backup nobody trusts:
//
//   pushed   the vault is on the remote as of last night
//   local    committed here, no remote connected yet. History, not backup.
//   failed   there is a remote and the push did not land. Loud on purpose.
//
// No model, no network beyond the push itself, no dependency beyond git.
// Never touches note content. Never deletes. Never force-pushes. Never saves
// a key or a file GitHub would refuse; it names what it left out, and /doctor
// shows it. A repo gets created if there is none, because local history on
// day one is still worth more than nothing.
//
// Usage: node backup.mjs [vault-path]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { vaultPath, today, now, backupState } from "../lib/vault.mjs";
import { gitPath, git, tryGit, reason, ensureIgnore, identityArgs, repoOf, halfDone, withLock, unstageUnsafe } from "../lib/git.mjs";

/** State file the heartbeat, session-start and doctor read. Lives in the vault, git-ignored. */
export const STATE_FILE = ".backup";

function writeState(vault, state) {
  try {
    // Merge, so a bad night does not erase the last good pushedAt.
    const prev = backupState(vault) || {};
    const next = { ...prev, ...state, at: new Date().toISOString() };
    fs.writeFileSync(path.join(vault, STATE_FILE), JSON.stringify(next, null, 2) + "\n", "utf8");
  } catch {
    // never fail the job over the status file
  }
}

function main() {
  const vault = process.argv[2] ? path.resolve(process.argv[2]) : vaultPath();
  if (!vault || !fs.existsSync(vault)) {
    console.error("backup: no vault configured");
    process.exit(1);
  }

  if (!gitPath()) {
    writeState(vault, { state: "failed", error: "git is not installed on this machine" });
    console.error("backup: git is not installed, nothing can be saved");
    process.exit(1);
  }

  // A vault with no repo gets one. Local history is the floor.
  if (!tryGit(vault, ["rev-parse", "--is-inside-work-tree"])) {
    git(vault, ["init", "-q", "-b", "main"]);
  }
  ensureIgnore(vault);

  // Saving now would finish somebody's half-done merge for them, conflict
  // marks and all.
  const { top, dir, ours } = repoOf(vault);
  const half = halfDone(vault, dir);
  if (half) {
    writeState(vault, { state: "failed", error: `${half} is half finished in your notes folder, so nothing was saved` });
    console.error(`backup: ${half} is half finished, nothing was saved`);
    process.exit(1);
  }

  // Commit whatever changed since last night, minus keys and files too big for
  // GitHub. A chat may be saving its own notes this minute; wait for it.
  const id = identityArgs(vault);
  const done = withLock(dir, 30_000, () => {
    // "." so that a vault inside a bigger project saves the vault, not the project.
    if (!git(vault, ["status", "--porcelain", "--", "."])) return { committed: false, left: [] };
    git(vault, ["add", "-A", "--", "."]);
    const left = unstageUnsafe(top);
    if (tryGit(vault, ["diff", "--cached", "--quiet"]) !== null) return { committed: false, left };
    const only = ours ? null : git(vault, ["diff", "--cached", "--name-only", "--no-renames", "--relative", "-z"], { raw: true });
    // Inside a bigger project, name the vault's files, so nothing else staged there goes along.
    git(vault, ["--literal-pathspecs", ...id, "commit", "-q", "-m", `backup ${today()} ${now()}`, ...(only ? ["--pathspec-from-file=-", "--pathspec-file-nul"] : [])], only ? { input: only } : {});
    return { committed: true, left };
  });
  if (!done) throw new Error("something else kept the history locked");
  const { committed } = done;
  const left = done.left.map((l) => `${l.file} (${l.why})`);

  // Anywhere to push to?
  const remote = tryGit(vault, ["remote", "get-url", "origin"]);
  if (!remote) {
    writeState(vault, { state: "local", committed, remote: null, error: null, left });
    console.log(
      `backup: ${committed ? "committed" : "nothing new"}, no remote connected. ` +
        "History is on this laptop only."
    );
    return;
  }

  // Push if there is anything the remote does not have. Never force.
  const upstream = tryGit(vault, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const behind = upstream ? Number(tryGit(vault, ["rev-list", "--count", "@{u}..HEAD"]) || 0) : 1;
  if (!committed && behind === 0) {
    writeState(vault, { state: "pushed", committed: false, remote, error: null, left });
    console.log("backup: nothing new, remote is current");
    return;
  }

  try {
    const args = upstream ? ["push", "-q"] : ["push", "-q", "-u", "origin", "HEAD"];
    git(vault, args, { timeout: 90_000 });
    writeState(vault, {
      state: "pushed",
      committed,
      remote,
      error: null, left,
      pushedAt: new Date().toISOString(),
    });
    console.log(`backup: pushed to ${remote}`);
  } catch (err) {
    const why = reason(err);
    writeState(vault, { state: "failed", committed, remote, error: why });
    console.error(`backup: committed locally but the push failed: ${why}`);
    process.exit(1);
  }
}

// Only run when executed directly. Importing this file (doctor, tests)
// must never trigger a backup.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (err) {
    console.error("backup failed: " + reason(err));
    process.exit(1);
  }
}
