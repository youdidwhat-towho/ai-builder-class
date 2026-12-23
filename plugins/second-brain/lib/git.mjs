// Saving the vault to its own history, safely. One place for it, because two
// things save now: the turn that just ended (hooks/memory.mjs) and the nightly
// backup (hooks/backup.mjs). They share the same rules on purpose. A key the
// first one refuses to save must not ride out to GitHub with the second.
//
// What it promises:
//   - never saves a key, a key file, or a huge file, and says which it left out
//   - never touches a merge that is half finished, or a repo somebody has locked
//   - one save at a time, however many chats are open
//   - never pushes, never forces, never deletes, never rewrites history
//   - never opens a window: not a password prompt, not Apple's "install the
//     developer tools" box

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { read } from "./vault.mjs";

const MB = 1024 * 1024;
/** A save after a turn is for notes. Anything bigger waits for the nightly job. */
export const TURN_LIMIT = 10 * MB;
/** GitHub refuses a file over 100 MB, and one refusal stops the whole push. */
export const NIGHT_LIMIT = 95 * MB;

/* ---------- running git ---------- */

let exe;
/** The git on this machine, or null. */
export function gitPath() {
  if (exe !== undefined) return exe;
  exe = null;
  const name = process.platform === "win32" ? "git.exe" : "git";
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    const file = dir && path.join(dir, name);
    if (!file || !fs.existsSync(file)) continue;
    if (file === "/usr/bin/git" && process.platform === "darwin" && !appleToolsInstalled()) continue;
    exe = file;
    break;
  }
  return exe;
}

/**
 * Every Mac has a /usr/bin/git. Without Apple's developer tools it is a
 * stand-in, and running it opens an "install the tools?" window. Once a night
 * that was odd. After every message it would be unbearable, so look first.
 */
function appleToolsInstalled() {
  if (fs.existsSync("/Library/Developer/CommandLineTools/usr/bin/git")) return true;
  return spawnSync("/usr/bin/xcode-select", ["-p"], { stdio: "ignore" }).status === 0;
}

export function git(vault, args, { timeout = 30_000, raw = false } = {}) {
  const file = gitPath();
  if (!file) throw new Error("git is not installed on this machine");
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  // Set when something else's git started us. They would aim this at its repo.
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[k];
  const out = execFileSync(file, args, {
    cwd: vault,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    windowsHide: true,
    maxBuffer: 64 * MB,
    env,
  });
  return raw ? out : out.trim();
}

export function tryGit(vault, args, opts) {
  try {
    return git(vault, args, opts);
  } catch {
    return null;
  }
}

/** The last useful line of a git failure, for a human. */
export function reason(err) {
  const text = (err.stderr?.toString() || err.stdout?.toString() || err.message || "").trim();
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  // git says the real cause on its first "fatal:" or "error:" line and then
  // adds advice. The advice is what a last-line grab returns, and "and the
  // repository exists." is not a reason anybody can act on.
  const line =
    lines.find((l) => /^(fatal|error):/i.test(l)) ||
    lines.find((l) => !/^(To |remote: *$|hint:|Please )/.test(l)) ||
    lines[0] ||
    "unknown";
  return line.replace(/^(fatal|error):\s*/i, "").slice(0, 200);
}

/* ---------- the repo ---------- */

/** Machine-local files that must never ride along in a backup. */
const IGNORE = [
  "# Search index, rebuilt on demand. Large and machine-specific.",
  ".search-index.json",
  "",
  "# Local state written by the daily jobs.",
  ".heartbeat",
  ".reflected",
  ".maintenance",
  ".backup",
  "",
  ".DS_Store",
  "",
];

/** Make sure the machine-local files stay out of the repo. Idempotent. */
export function ensureIgnore(vault) {
  const file = path.join(vault, ".gitignore");
  const have = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const want = IGNORE.filter((l) => l && !l.startsWith("#") && !have.split("\n").includes(l));
  if (!have) fs.writeFileSync(file, IGNORE.join("\n"), "utf8");
  else if (want.length) fs.appendFileSync(file, "\n" + want.join("\n") + "\n", "utf8");
}

/**
 * A commit needs an author. Most people never set one, and a nightly job
 * that dies on "please tell me who you are" is a backup that never ran.
 * Use the name they gave at onboarding, fall back to the login name.
 */
export function identityArgs(vault) {
  const hasName = tryGit(vault, ["config", "user.name"]);
  const hasEmail = tryGit(vault, ["config", "user.email"]);
  if (hasName && hasEmail) return [];
  const memory = read(vault, "MEMORY.md");
  const m = memory.match(/^[ \t]*[-*]?[ \t]*name:[ \t]*(\S.*)$/im);
  const login = os.userInfo().username || "second-brain";
  const name = (m ? m[1].trim() : login) || login;
  const email = `${login.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")}@second-brain.local`;
  return ["-c", `user.name=${name}`, "-c", `user.email=${email}`];
}

const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

/** { top, dir } of the repo the vault sits in, or null when there is none. */
export function repoOf(vault) {
  const out = tryGit(vault, ["rev-parse", "--show-toplevel", "--absolute-git-dir"]);
  if (!out) return null;
  const [top, dir] = out.split(/\r?\n/);
  return { top, dir, ours: real(top) === real(vault) };
}

/** Something half done in this repo that a commit would step on, in plain words. */
export function halfDone(dir) {
  const at = (n) => fs.existsSync(path.join(dir, n));
  if (at("MERGE_HEAD")) return "a merge";
  if (at("rebase-merge") || at("rebase-apply")) return "a rebase";
  if (at("CHERRY_PICK_HEAD") || at("REVERT_HEAD") || at("sequencer")) return "a git change";
  if (at("BISECT_LOG")) return "a git search";
  return null;
}

/**
 * Hold the one save lock while fn runs. Returns null, without running it, when
 * another save is still going after waitMs. A lock left by a crash ages out.
 */
export function withLock(dir, waitMs, fn) {
  const lock = path.join(dir, "second-brain-save.lock");
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
    let age = 0;
    try {
      age = Date.now() - fs.statSync(lock).mtimeMs;
    } catch {
      continue; // just released
    }
    if (age > 120_000) {
      try {
        fs.rmdirSync(lock);
      } catch {
        // somebody else cleared it
      }
      continue;
    }
    if (Date.now() >= until) return null;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  try {
    return fn();
  } finally {
    try {
      fs.rmdirSync(lock);
    } catch {
      // already gone
    }
  }
}

/* ---------- what never gets saved ---------- */

const KEY_FILES = [
  /^\.env(\..+)?$/i,
  /\.env$/i,
  /\.(pem|p12|pfx|jks|keystore|kdbx|ppk)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)[^.]*$/i,
  /^(\.netrc|_netrc|\.npmrc|\.pypirc|\.git-credentials|\.htpasswd)$/i,
  /^(credentials|token|token_cache|client_secret.*|service-account.*|.*-adminsdk.*)\.json$/i,
  /^secrets?\.(json|ya?ml|toml|ini)$/i,
  /^(my[-_ ]?)?(passwords?|secrets?|credentials|logins?|api[-_ ]?keys?)\.\w+$/i,
];

/** Shapes that are keys wherever they turn up. */
const KEYS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{32,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_\w{30,}/,
  /\bA[KS]IA[0-9A-Z]{16}\b/,
  /\bxox[abeprs]-[A-Za-z0-9-]{20,}/,
  /\bAIza[\w-]{35}/,
  /\bya29\.[\w-]{30,}/,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{20,}/,
  /\bSG\.[\w-]{20,}\.[\w-]{20,}/,
  /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/, // a Telegram bot
  /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/,
  /\b(?:api[_-]?key|password|passwd|secret|token)['"]?\s*[:=]\s*['"][^'"\s]{12,}['"]/i,
];

const ALL_KEYS = new RegExp(KEYS.map((k) => `(?:${k.source})`).join("|"), "gi");
const SPOKEN = /((?:password|passcode|pass ?phrase|secret|api[_ -]?key|token)\s*(?:is|:|=)\s*)\S+/gi;

/** The same text with anything key-shaped, and any spelled-out password, blanked. */
export function hideKeys(text) {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END[^\n]*|$)/g, "<hidden key>")
    .replace(ALL_KEYS, "<hidden key>")
    .replace(SPOKEN, "$1<hidden>");
}

/** Why this file must stay out of history, in plain words. Null when it is fine. */
export function unsafe(vault, rel, limit = TURN_LIMIT) {
  const file = path.join(vault, rel);
  const name = path.basename(rel);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return null; // gone from disk: history just records that it went
  }
  if (!stat.isFile()) return null;
  if (KEY_FILES.some((re) => re.test(name))) return "it looks like a file for keys or passwords";
  if (stat.size > limit) return `it is ${Math.round(stat.size / MB)} MB`;
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    return "it could not be read";
  }
  // Keynote decks also end in .key. Those are zip files and start with "PK".
  if (/\.key$/i.test(name) && bytes.subarray(0, 2).toString("latin1") !== "PK") return "it looks like a file for keys or passwords";
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe; // how older Windows shells write text
  if (!wide && bytes.subarray(0, 8192).includes(0)) return null; // a picture or a PDF, not text
  const text = bytes.toString(wide ? "utf16le" : "utf8");
  return KEYS.some((re) => re.test(text)) ? "it holds something that looks like a key" : null;
}

/* ---------- saving ---------- */

/** `git status` for these paths only: [{ code, file }]. */
function changed(vault, rels) {
  const out = git(vault, ["--no-optional-locks", "--literal-pathspecs", "status", "--porcelain=v1", "-z", "-uall", "--", ...rels], { timeout: 8000, raw: true });
  const parts = out.split("\0");
  const found = [];
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const code = parts[i].slice(0, 2);
    found.push({ code, file: parts[i].slice(3) });
    if (/[RC]/.test(code)) i++; // the old name follows a rename
  }
  return found;
}

/**
 * Save these files, and only these, to the vault's history.
 *
 * Returns { saved, left: [{ file, why }], problem, kind }. `problem` is a
 * sentence when nothing could be saved, and `kind` says which sort it was:
 *   none     there is no git here, or the notes sit inside another project's
 *            repo. Nothing to do and nothing to say: /doctor covers both.
 *   busy     another save, or a lock. It clears by itself; the next turn retries.
 *   stuck    a merge or the like. Only a person can finish it.
 *   failed   git said no.
 */
export function saveFiles(vault, rels, message) {
  const nothing = (kind, problem) => ({ saved: 0, left: [], kind, problem });
  if (!rels.length) return nothing(null, null);
  if (!gitPath()) return nothing("none", "git is not installed on this machine");
  let repo = repoOf(vault);
  if (!repo) {
    // Same as the nightly job: a vault with no repo gets one. Local only.
    git(vault, ["init", "-q", "-b", "main"]);
    ensureIgnore(vault);
    repo = repoOf(vault);
  }
  if (!repo?.ours) return nothing("none", "the notes folder sits inside another project");
  const half = halfDone(repo.dir);
  if (half) return nothing("stuck", `${half} is half finished in your notes folder`);
  if (!/^ref:/.test(fs.readFileSync(path.join(repo.dir, "HEAD"), "utf8"))) return nothing("stuck", "your notes folder is on an old version, not on its main line");

  const done = withLock(repo.dir, 1500, () => {
    if (fs.existsSync(path.join(repo.dir, "index.lock"))) return nothing("busy", "something else is using the history right now");
    const left = [];
    const files = [];
    const fresh = [];
    for (const c of changed(vault, rels)) {
      if (c.file.endsWith("/")) continue; // a project with its own history
      if (/U|AA|DD/.test(c.code)) continue;
      const why = unsafe(vault, c.file);
      if (why) left.push({ file: c.file, why });
      else {
        files.push(c.file);
        if (c.code === "??") fresh.push(c.file);
      }
    }
    if (!files.length) return { saved: 0, left, kind: null, problem: null };
    const lit = "--literal-pathspecs";
    try {
      if (fresh.length) git(vault, [lit, "add", "--", ...fresh], { timeout: 8000 });
      // Signing can open a passphrase window. Not for an automatic local save.
      git(vault, [lit, ...identityArgs(vault), "-c", "commit.gpgsign=false", "commit", "-q", "-m", message, "--", ...files], { timeout: 8000 });
    } catch (err) {
      // Put the staging area back the way it was found.
      if (fresh.length) tryGit(vault, [lit, "rm", "-q", "--cached", "--", ...fresh], { timeout: 4000 });
      const why = reason(err);
      return { ...nothing(/index\.lock|cannot lock/i.test(why) ? "busy" : "failed", why), left };
    }
    return { saved: files.length, left, kind: null, problem: null };
  });
  return done || nothing("busy", "another chat is saving right now");
}

/** Take anything that must not be saved back out of what `git add -A` staged. */
export function unstageUnsafe(vault, limit = NIGHT_LIMIT) {
  const staged = git(vault, ["diff", "--cached", "--name-only", "--no-renames", "-z"], { raw: true }).split("\0").filter(Boolean);
  const left = staged.map((file) => ({ file, why: unsafe(vault, file, limit) })).filter((x) => x.why);
  const born = tryGit(vault, ["rev-parse", "-q", "--verify", "HEAD"]);
  for (let i = 0; i < left.length; i += 200) {
    const files = left.slice(i, i + 200).map((x) => x.file);
    git(vault, ["--literal-pathspecs", ...(born ? ["reset", "-q"] : ["rm", "-q", "--cached"]), "--", ...files]);
  }
  return left;
}
