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
import { createHash } from "node:crypto";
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

export function git(vault, args, { timeout = 30_000, raw = false, index = null, input } = {}) {
  const file = gitPath();
  if (!file) throw new Error("git is not installed on this machine");
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  // Set when something else's git started us. They would aim this at its repo.
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[k];
  if (index) env.GIT_INDEX_FILE = index;
  const out = execFileSync(file, args, {
    cwd: vault,
    encoding: raw === "bytes" ? "buffer" : "utf8",
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    input,
    timeout,
    windowsHide: true,
    maxBuffer: 256 * MB,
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
  if (err.code === "ETIMEDOUT") return "it took too long";
  const text = (err.stderr?.toString() || err.stdout?.toString() || err.message || "").replace(/^Command failed:.*$/m, "git stopped without saying why").trim();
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
  const has = tryGit(vault, ["config", "--get-regexp", "^user\\.(name|email)$"]) || "";
  if (/^user\.name ./m.test(has) && /^user\.email ./m.test(has)) return [];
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
export function halfDone(vault, dir) {
  const at = (n) => fs.existsSync(path.join(dir, n));
  if (at("MERGE_HEAD")) return "a merge";
  if (at("rebase-merge") || at("rebase-apply")) return "a rebase";
  if (at("CHERRY_PICK_HEAD") || at("REVERT_HEAD") || at("sequencer")) return "a git change";
  if (at("BISECT_LOG")) return "a git search";
  if (tryGit(vault, ["ls-files", "-u"], { timeout: 8000 })) return "a merge"; // conflicts with no marker, like after a stash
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
        continue;
      } catch {
        // somebody else cleared it, or it will not go
      }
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
  /^(my[-_ ]?)?(passwords?|secrets?|credentials|logins?|tokens?|api[-_ ]?keys?)\.\w+$/i,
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
  // Spelled out in a note: "password: tiger-lily-9". The value has to look like
  // one, with letters and a digit in it, or "password: ask Ann" would count.
  /\b[\w-]*(?:password|passwd|passcode|secret|api[_ -]?key|token)['"]?\s*(?:is|:|=)\s*['"`]?(?!1password)(?=[^\s'"`]*\d)(?=[^\s'"`]*[a-z])[^\s'"`,;]{8,}/i,
  /\b(?:password|passwd|passcode)['"]?\s*(?:(?:is|:|=)\s*['"`]?\d{4,}|[:=]\s*['"`]?(?=[^\s'"`]*[a-z])[^\s'"`,;]*[^\s'"`,;.a-z][^\s'"`,;]*[a-z][^\s'"`,;]*(?<=[^\s'"`,;]{6,}))(?=$|[\s'"`,;.])/im,
  // In quotes, or one plain word that is all there is: "password: sunflowers".
  /\b(?:password|passwd|passcode)['"]?\s*[:=]\s*(?:"[^"\n]{4,}"|'[^'\n]{4,}'|(?!(?:required|optional|unknown|changed|change|expired|forgotten|hidden|redacted|missing|pending|needed|reset|lastpass|bitwarden|keychain|dashlane)\b)[a-z]{6,}[ \t]*$)/im,
];

const ALL_KEYS = new RegExp(KEYS.map((k) => `(?:${k.source})`).join("|"), "gi");
const SPOKEN = /((?:pass ?phrase)\s*(?:is|:|=)\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\n.]+)|((?:password|passcode|secret|api[_ -]?key|token)\s*(?:is|:|=)\s*)(?:"[^"\n]*"|'[^'\n]*'|\S+)/gi;

/** The same text with anything key-shaped, and any spelled-out password, blanked. */
export function hideKeys(text) {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END[^\n]*|$)/g, "<hidden key>")
    .replace(SPOKEN, (_, phrase, word) => `${phrase || word}<hidden>`) // first, or a key pattern could take only half of it
    .replace(ALL_KEYS, "<hidden key>");
}

/** Why something with this name, size and content must stay out of history. Null when it is fine. */
function judge(name, size, bytesOf, limit) {
  const keyFile = "it looks like a file for keys or passwords";
  if (KEY_FILES.some((re) => re.test(name))) return keyFile;
  if (size > limit) return `it is ${Math.round(size / MB)} MB`;
  const bytes = bytesOf();
  // Keynote decks also end in .key. Those are zip files and start with "PK".
  if (/\.key$/i.test(name) && bytes.subarray(0, 2).toString("latin1") !== "PK") return keyFile;
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe; // how older Windows shells write text
  if (!wide && bytes.subarray(0, 8192).includes(0)) return null; // a picture or a PDF, not text
  const text = bytes.toString(wide ? "utf16le" : "utf8");
  return KEYS.some((re) => re.test(text)) ? "it holds something that looks like a key or a password" : null;
}

const lit = "--literal-pathspecs";
const BATCH = 100; // names per git call: Windows cuts a command line off at 32,000 letters
const inBatches = (list, fn) => {
  const out = [];
  for (let i = 0; i < list.length; i += BATCH) out.push(...fn(list.slice(i, i + BATCH)));
  return out;
};
const blobId = (bytes, letters) => createHash(letters === 64 ? "sha256" : "sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

/**
 * Which staged files must not be saved: [{ file, why }].
 *
 * It judges the very bytes git is holding, not the file on disk a moment
 * before or after. A note can change while it is being saved, and "never saves
 * a key" has to be true then too.
 */
function unsafeStaged(top, files, limit, index = null) {
  return inBatches(files, (some) => {
    const left = [];
    for (const row of git(top, [lit, "ls-files", "-s", "-z", "--", ...some], { raw: true, index }).split("\0")) {
      const m = row.match(/^(\d+) ([0-9a-f]+) \d\t([\s\S]+)$/);
      if (!m || !m[1].startsWith("100")) continue; // a link, or a project of its own
      const [, , id, file] = m;
      let bytes = null;
      try {
        const now = fs.readFileSync(path.join(top, file));
        if (blobId(now, id.length) === id) bytes = now;
      } catch {
        // gone or locked: ask git
      }
      const size = bytes ? bytes.length : Number(git(top, ["cat-file", "-s", id]));
      const why = judge(path.basename(file), size, () => bytes || git(top, ["cat-file", "blob", id], { raw: "bytes" }), limit);
      if (why) left.push({ file, why });
    }
    return left;
  });
}

/* ---------- saving ---------- */

/** `git status` for these paths only: [{ code, file }]. */
function changed(vault, rels) {
  return inBatches(rels, (some) => {
    const parts = git(vault, ["--no-optional-locks", lit, "status", "--porcelain=v1", "-z", "-uall", "--no-renames", "--", ...some], { timeout: 8000, raw: true }).split("\0");
    return parts.filter(Boolean).map((p) => ({ code: p.slice(0, 2), file: p.slice(3) }));
  });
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
  try {
    return rels.length ? trySave(vault, rels, message) : outcome(null, null);
  } catch (err) {
    const why = reason(err);
    return outcome(/index\.lock|cannot lock/i.test(why) ? "busy" : "failed", why);
  }
}

const outcome = (kind, problem, left = [], saved = 0) => ({ saved, left, kind, problem });

function trySave(vault, rels, message) {
  if (!gitPath()) return outcome("none", "git is not installed on this machine");
  let repo = repoOf(vault);
  if (!repo) {
    // Same as the nightly job: a vault with no repo gets one. Local only.
    git(vault, ["init", "-q", "-b", "main"]);
    ensureIgnore(vault);
    repo = repoOf(vault);
  }
  if (!repo?.ours) return outcome("none", "the notes folder sits inside another project");
  const half = halfDone(vault, repo.dir);
  if (half) return outcome("stuck", `${half} is half finished in your notes folder`);
  if (!/^ref:/.test(fs.readFileSync(path.join(repo.dir, "HEAD"), "utf8"))) return outcome("stuck", "your notes folder is on an old version, not on its main line");

  const done = withLock(repo.dir, 1500, () => {
    const theirs = path.join(repo.dir, "index");
    if (fs.existsSync(`${theirs}.lock`)) return outcome("busy", "something else is using the history right now");
    // Only what is changed and not yet staged. A file somebody staged by hand
    // is on its way into a save of theirs.
    const rows = changed(vault, rels);
    const staged = new Set(rows.filter((c) => /^[^ ?]/.test(c.code)).map((c) => c.file));
    let files = [...new Set(rows.filter((c) => !c.file.endsWith("/") && !staged.has(c.file)).map((c) => c.file))];
    if (!files.length) return outcome(null, null);

    // The save is put together beside the staging area, never in it, so what
    // somebody has staged there is neither saved nor lost.
    const index = `${theirs}.second-brain-${process.pid}`;
    // Built with git's own parts instead of "git commit", so nothing, not even
    // a check somebody hung on commits, can add a file after it was judged.
    const parent = tryGit(vault, ["rev-parse", "-q", "--verify", "HEAD"]);
    const left = [];
    try {
      for (;;) {
        if (fs.existsSync(theirs)) fs.copyFileSync(theirs, index); // it knows which files are unchanged, so git need not read them all
        if (parent) git(vault, ["read-tree", "-m", "-i", parent], { timeout: 8000, index });
        else fs.rmSync(index, { force: true });
        inBatches(files, (some) => (git(vault, [lit, "add", "--", ...some], { timeout: 8000, index }), []));
        const bad = unsafeStaged(vault, files, TURN_LIMIT, index);
        if (!bad.length) break;
        left.push(...bad);
        const fewer = files.filter((f) => !bad.some((b) => b.file === f || b.file.startsWith(`${f}/`)));
        if (!fewer.length || fewer.length === files.length) return outcome(null, null, left);
        files = fewer;
      }
      const tree = git(vault, ["write-tree"], { timeout: 8000, index });
      if (parent && tree === git(vault, ["rev-parse", `${parent}^{tree}`])) return outcome(null, null, left);
      const id = git(vault, [...identityArgs(vault), "commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", message], { timeout: 8000 });
      // Only if the history still ends where it did a moment ago.
      git(vault, ["update-ref", "-m", `commit: ${message}`, "HEAD", id, parent || "0".repeat(id.length)], { timeout: 8000 });
    } catch (err) {
      const why = reason(err);
      return outcome(/\.lock|cannot lock|but expected|already exists/i.test(why) ? "busy" : "failed", why, left);
    } finally {
      fs.rmSync(index, { force: true });
    }
    // Tell the staging area that these files are now as saved.
    for (let i = 0; i < 10; i++) {
      if (inBatches(files, (some) => (tryGit(vault, [lit, "reset", "-q", "--", ...some], { timeout: 8000 }) === null ? [1] : [])).length === 0) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); // somebody is using it this moment
    }
    return outcome(null, null, left, files.length);
  });
  return done || outcome("busy", "another chat is saving right now");
}

/**
 * Take anything that must not be saved back out of what `git add -A` staged.
 * `top` is the repo's own folder: git names staged files from there, also when
 * the vault is only a part of it.
 */
export function unstageUnsafe(top, limit = NIGHT_LIMIT) {
  const staged = git(top, ["diff", "--cached", "--name-only", "--no-renames", "--diff-filter=d", "-z"], { raw: true }).split("\0").filter(Boolean);
  const left = unsafeStaged(top, staged, limit);
  const born = tryGit(top, ["rev-parse", "-q", "--verify", "HEAD"]);
  inBatches(left.map((x) => x.file), (some) => (git(top, [lit, ...(born ? ["reset", "-q"] : ["rm", "-q", "--cached"]), "--", ...some]), []));
  return left;
}
