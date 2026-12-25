#!/usr/bin/env node
// Keeping the nightly jobs and the status bar on the installed version.
//
// Setup used to write the version's own folder into three scheduled jobs and
// the settings file. A plugin update moves the kit to a new folder and touches
// none of those, so the jobs kept running the old version and would have
// stopped, backup included, once Claude Code cleared it away.
//
// This moves them, once, to a path with no version in it (see run.mjs). It
// runs by itself the first time a new version opens a chat, because the first
// update is always carried out by the old version's instructions.
//
// What it will not do:
//   - touch a path the kit did not write. Only one that names a numbered
//     version folder of this kit counts.
//   - turn on a job somebody switched off, or change when a job runs. It edits
//     the path inside the job and nothing else.
//   - run twice at the same time.
//
//   node paths.mjs repair      what a new version's first chat starts

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { kitHome, IS_WIN, IS_MAC, scheduleEvery, scheduleExists } from "./platform.mjs";
import { EVERY_MIN, getNotes, setNotes, jobOn } from "./notes.mjs";
import { SETTINGS } from "./settings.mjs";
import { byVersion } from "./run.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.dirname(HERE);
export const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, ".claude-plugin", "plugin.json"), "utf8")).version;
  } catch {
    return "unknown";
  }
})();

export const RUNNER = path.join(kitHome(), "run.mjs");
const INSTALLED = path.join(kitHome(), "installed.json");
const LOCK = path.join(kitHome(), "repair.lock");
export const JOBS = ["heartbeat", "reflect", "backup"];
const label = (job) => `com.secondbrain.${job}`;
export const NOTES_JOB = "com.secondbrain.notes";

/**
 * Put the chat notes job in place: every 15 minutes, through the runner. Only
 * where setup has been run, so a copy of the kit that is not installed never
 * registers anything.
 */
export function scheduleNotes() {
  if (!fs.existsSync(RUNNER)) return { ok: false, detail: "setup has not been run on this computer" };
  const r = scheduleEvery({ label: NOTES_JOB, scriptPath: RUNNER, args: ["notes"], minutes: EVERY_MIN });
  if (r.ok) setNotes({ scheduled: true });
  return r;
}

/**
 * An update brings the chat notes job to a computer that was set up before it
 * existed. Once: a job somebody took away afterwards stays away. And only
 * beside the kit's other jobs, so a computer that has none gets none.
 */
function addNotesJob() {
  const n = getNotes();
  if (n.scheduled || !jobOn(n)) return false;
  const has = IS_MAC ? fs.existsSync(plist("heartbeat")) : IS_WIN ? scheduleExists(label("heartbeat")) : false;
  if (!has) return false;
  const r = scheduleNotes();
  if (!r.ok) throw new Error(r.detail);
  return true;
}

/** A path setup wrote: this kit, in a numbered folder of Claude Code's plugin store. */
const KIT_PATH = /[^"<>\n]*[\\/]cache[\\/]+[^\\/"<>\n]+[\\/]+second-brain[\\/]+(\d+\.\d+\.\d+)[\\/]+hooks[\\/]+(heartbeat|reflect|backup|statusline)\.mjs/;

const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const readText = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** Swap a file in one step, keeping its permissions and following a link to the real one. */
function replace(file, text, encoding = "utf8") {
  const target = fs.realpathSync(file);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { encoding, mode: fs.statSync(target).mode });
  fs.renameSync(tmp, target);
}

/** Put the runner in place and note which folder it should look beside. */
export function installRunner(more = {}) {
  fs.mkdirSync(kitHome(), { recursive: true });
  const ours = fs.readFileSync(path.join(HERE, "run.mjs"), "utf8");
  if (readText(RUNNER) !== ours) {
    const tmp = `${RUNNER}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, ours, "utf8");
    fs.renameSync(tmp, RUNNER);
  }
  const tmp = `${INSTALLED}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ root: ROOT, version: VERSION, ...more }, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, INSTALLED);
}

/* ---------- the jobs ---------- */

const plist = (job) => path.join(os.homedir(), "Library", "LaunchAgents", `${label(job)}.plist`);

/** The text that says what a scheduled job runs, or null when there is no such job. */
function jobText(job) {
  if (IS_MAC) return readText(plist(job));
  if (!IS_WIN) return null;
  try {
    const out = execFileSync("schtasks", ["/Query", "/TN", label(job), "/XML"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: 15_000 });
    return (out[1] === 0 || (out[0] === 0xff && out[1] === 0xfe) ? out.toString("utf16le") : out.toString("utf8")).replace(/&quot;/g, '"');
  } catch {
    return null;
  }
}

const launchctl = (...args) => execFileSync("launchctl", args, { encoding: "utf8", stdio: "pipe", timeout: 10_000 });
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const domain = () => `gui/${process.getuid()}`;
const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Left behind while a job is off because of us. Until it is back on, it is owed a start. */
const owed = (job) => path.join(kitHome(), `restart-${job}`);

/** Is this job switched on right now? One that was unloaded or disabled stays that way. */
function macJobIsOn(job) {
  if (fs.existsSync(owed(job))) return true;
  try {
    launchctl("print", `${domain()}/${label(job)}`);
  } catch (err) {
    if (err.status === 113 || /could not find/i.test(err.stderr || "")) return false; // how a Mac says there is no such job
    throw err; // it could not look, which is not the same. Leave the job be and try again next time.
  }
  try {
    return !new RegExp(`"${label(job)}"\\s*=>\\s*(disabled|true)`).test(launchctl("print-disabled", domain()));
  } catch {
    return true; // it is loaded, and nothing says otherwise
  }
}

const macJobIsLoaded = (job) => {
  try {
    launchctl("print", `${domain()}/${label(job)}`);
    return true;
  } catch {
    return false;
  }
};

/**
 * Have the Mac read the job's file again. A job that is running this minute
 * can take a moment to go, or say it failed while it goes, so what counts is
 * whether the new one loads.
 */
function reloadMacJob(job) {
  fs.writeFileSync(owed(job), "");
  if (macJobIsLoaded(job)) {
    try {
      launchctl("bootout", `${domain()}/${label(job)}`);
    } catch {
      // loadMacJob keeps trying until it is gone
    }
  }
  loadMacJob(job);
}

function loadMacJob(job) {
  for (let i = 0; ; i++) {
    try {
      launchctl("bootstrap", domain(), plist(job));
      fs.rmSync(owed(job), { force: true });
      return;
    } catch (err) {
      if (i >= 8) throw err; // it takes launchd a moment to let go of the old one
      pause(250);
    }
  }
}

/** Move one job. Returns true when it changed something. */
function moveJob(job) {
  let text = jobText(job);
  if (text === null && IS_WIN) {
    pause(1000); // Windows says the same for "no such job" and "ask me later", so ask twice
    text = jobText(job);
  }
  const hit = text?.match(KIT_PATH);
  if (!hit) {
    if (!text || !fs.existsSync(owed(job))) return false;
    reloadMacJob(job);
    return true;
  }
  if (IS_MAC) {
    let next = text.replace(`<string>${hit[0]}</string>`, () => `<string>${xml(RUNNER)}</string>\n    <string>${job}</string>`);
    if (next === text) return false; // not the shape setup writes, so not ours to edit
    // The Node it names can be gone too, after a Node update. Only then, use this one.
    const node = next.match(/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]+)<\/string>/)?.[1];
    if (node && !fs.existsSync(node)) next = next.replace(`<string>${node}</string>`, () => `<string>${process.execPath}</string>`);
    const on = macJobIsOn(job);
    replace(plist(job), next);
    if (!on) return true; // the new path waits in the file for the day it is switched back on
    try {
      reloadMacJob(job);
    } catch (err) {
      replace(plist(job), text); // the job as it was beats no job
      if (macJobIsLoaded(job)) fs.rmSync(owed(job), { force: true }); // it never went away. All of this again next time.
      else loadMacJob(job);
      throw err;
    }
    return true;
  }
  // Windows hands out the whole task as XML and takes it back the same way,
  // with its time and its on or off switch as they were. Setup used to store
  // the paths with a stray \" around them, which Windows cannot start, so the
  // quotes are written fresh.
  const node = text.match(/<Command>(?:\\?")?([^"<]*?)\\?"?<\/Command>/)?.[1];
  if (!node || !/node(\.exe)?$/i.test(node)) return false; // not the shape setup writes
  const next = text
    .replace(/<Command>[^<]*<\/Command>/, () => `<Command>"${fs.existsSync(node) ? node : xml(process.execPath)}"</Command>`)
    .replace(new RegExp(`(?:\\\\?")?${literal(hit[0])}(?:\\\\?")?`), () => `"${xml(RUNNER)}" ${job}`);
  const file = path.join(os.tmpdir(), `second-brain-${job}-${process.pid}.xml`);
  fs.writeFileSync(file, "\ufeff" + next.replace(/^\ufeff/, "").replace(/encoding="[^"]*"/i, 'encoding="UTF-16"'), "utf16le");
  try {
    execFileSync("schtasks", ["/Create", "/F", "/TN", label(job), "/XML", file], { stdio: "pipe", windowsHide: true, timeout: 15_000 });
  } finally {
    fs.rmSync(file, { force: true });
  }
  return true;
}

/* ---------- the status bar ---------- */

/** Every settings file a chat on this machine may read: the usual one, and an app's own copy. */
export function settingsFiles() {
  const own = process.env.CLAUDE_CONFIG_DIR && path.join(process.env.CLAUDE_CONFIG_DIR, "settings.json");
  const seen = new Map();
  for (const f of [SETTINGS, own]) if (f && fs.existsSync(f)) seen.set(fs.realpathSync(f), f);
  return [...seen.keys()];
}

/** Move the status bar in one settings file. Every other character stays as it was. */
function moveStatusBar(file) {
  const text = fs.readFileSync(file, "utf8");
  const command = JSON.parse(text).statusLine?.command;
  if (typeof command !== "string") return false;
  // Only the path. Somebody may have built a longer command around it.
  const moved = command.replace(/"[^"]*"|'[^']*'|[^\s"']+/g, (word) => (new RegExp(`^["']?${KIT_PATH.source}["']?$`).test(word) ? `${JSON.stringify(RUNNER)} statusline` : word));
  if (moved === command) return false;
  const next = text.replace(JSON.stringify(command), () => JSON.stringify(moved));
  if (next === text || JSON.parse(next).statusLine.command !== moved) return false;
  if (fs.readFileSync(file, "utf8") !== text) return false; // Claude Code just wrote it. Next time.
  replace(file, next);
  return true;
}

export const statusCommand = () => `node ${JSON.stringify(RUNNER)} statusline`;

/* ---------- search ---------- */

export const ENGINE = path.join("node_modules", "@huggingface", "transformers", "package.json");

/** Setup installs the search engine inside the version's folder too. Bring it along. */
function bringSearch() {
  if (fs.existsSync(path.join(ROOT, ENGINE))) return false;
  const beside = path.dirname(ROOT);
  const from = fs
    .readdirSync(beside)
    .filter((n) => /^\d+\.\d+\.\d+$/.test(n) && fs.existsSync(path.join(beside, n, ENGINE)))
    .map((n) => path.join(beside, n))
    .sort(byVersion)[0];
  if (!from) return false;
  const to = path.join(ROOT, "node_modules");
  if (fs.existsSync(to)) return false;
  const part = `${to}.part-${process.pid}`;
  // On a Mac this shares the disk space of the original instead of doubling it.
  fs.cpSync(path.join(from, "node_modules"), part, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
  fs.renameSync(part, to);
  return true;
}

/* ---------- when it runs ---------- */

/** What the status bar in this settings file runs. */
const barIn = (file) => {
  try {
    return String(JSON.parse(fs.readFileSync(file, "utf8")).statusLine?.command || "");
  } catch {
    return ""; // /doctor reports a settings file it cannot read by itself
  }
};

/**
 * Has this version already looked after the paths on this machine? An app can
 * bring a settings file of its own, so the one in use is looked at every time.
 */
const settled = () => {
  try {
    const i = JSON.parse(fs.readFileSync(INSTALLED, "utf8"));
    return i.root === ROOT && i.version === VERSION && i.repaired === true && !JOBS.some((j) => fs.existsSync(owed(j))) && !settingsFiles().some((f) => KIT_PATH.test(barIn(f)));
  } catch {
    return false;
  }
};

/**
 * Called when a chat opens. Costs one small read once things are settled.
 * The work itself runs in a process of its own: a chat that is closed half
 * way through must not leave a job switched off.
 */
export function repairIfNew() {
  if (settled()) return;
  if (!/^\d+\.\d+\.\d+$/.test(path.basename(ROOT))) return; // run from a folder of its own, not from an install
  spawn(process.execPath, [fileURLToPath(import.meta.url), "repair"], { detached: true, stdio: "ignore", windowsHide: true, cwd: os.homedir() }).unref();
}

export function repair() {
  fs.mkdirSync(kitHome(), { recursive: true });
  try {
    fs.mkdirSync(LOCK);
  } catch {
    if (Date.now() - (fs.statSync(LOCK, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) < 10 * 60_000) return null; // another chat is on it
    fs.rmSync(LOCK, { recursive: true, force: true });
    fs.mkdirSync(LOCK);
  }
  const moved = [];
  const problems = [];
  const step = (name, fn) => {
    try {
      if (fn()) moved.push(name);
    } catch (err) {
      problems.push(`${name}: ${(err.stderr?.toString() || err.message || "").trim().split("\n")[0].slice(0, 160)}`);
    }
  };
  try {
    if (settled()) return { moved, problems };
    installRunner();
    for (const job of JOBS) step(job, () => moveJob(job));
    for (const file of settingsFiles()) step("status bar", () => moveStatusBar(file));
    step("search", bringSearch);
    step("chat notes job", addNotesJob);
    installRunner({ repaired: !problems.length, at: new Date().toISOString(), moved, problems });
    return { moved, problems };
  } finally {
    fs.rmSync(LOCK, { recursive: true, force: true });
  }
}

/* ---------- for /doctor ---------- */

/**
 * Anything still tied to one version's folder: [{ name, version, gone }].
 * Only what the kit wrote is looked at. A path somebody chose is theirs.
 */
export function tiedToAVersion() {
  const out = [];
  const look = (name, text) => {
    const hit = text?.match(KIT_PATH);
    if (hit && hit[1] !== VERSION) out.push({ name, version: hit[1], gone: !fs.existsSync(hit[0].replace(/\\\\/g, "\\")) });
    else if (text?.includes(RUNNER.replace(/\\/g, name === "status bar" ? "\\\\" : "\\")) && !fs.existsSync(RUNNER)) out.push({ name, version: null, gone: true });
  };
  const names = { heartbeat: "daily check-in", reflect: "nightly reflection", backup: "nightly backup" };
  for (const job of JOBS) look(names[job], jobText(job));
  for (const file of settingsFiles()) look("status bar", barIn(file));
  return out;
}

if (process.argv[2] === "repair" && process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) repair();
