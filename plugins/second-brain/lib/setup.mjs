#!/usr/bin/env node
/*
 * First-run setup. Everything the plugin system cannot do for us.
 *
 * Installing the plugin gets the hooks, commands, and skills in place.
 * Three things still need a real process:
 *
 *   1. Creating the vault folder and its starter contents
 *   2. Registering the daily jobs (launchd on Mac, Task Scheduler on Windows)
 *   3. Installing the local embedding model for search
 *
 * Safe to run again. Re-running is the documented fix for almost any
 * problem, so it must never touch a note the student wrote.
 *
 * Usage: node setup.mjs [vault-path]
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/* Windows: node's ESM loader rejects a bare "C:\..." path.
   Every dynamic import of a local file has to go through a file:// URL. */
const load = (file) => import(pathToFileURL(path.join(HERE, file)).href);
const PLUGIN = path.dirname(HERE);
const CONFIG = path.join(os.homedir(), ".claude", "second-brain.json");

const steps = [];
let hardFail = false;

function report(name, state, detail) {
  const mark = state === "ok" ? "  OK  " : state === "warn" ? " WARN " : " FAIL ";
  console.log(`  [${mark}] ${name}: ${detail}`);
  steps.push({ name, state, detail });
  if (state === "fail") hardFail = true;
}

/** Copy without clobbering. This is what makes re-running safe. */
function copyTree(src, dest, skip = "") {
  if (!fs.existsSync(src)) return 0;
  fs.mkdirSync(dest, { recursive: true });
  let n = 0;
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === skip) continue;
    const from = path.join(src, e.name);
    const to = path.join(dest, e.name);
    if (e.isDirectory()) n += copyTree(from, to);
    else if (!fs.existsSync(to)) {
      fs.copyFileSync(from, to);
      n++;
    }
  }
  return n;
}

async function main() {
  console.log("");
  console.log("  SETTING UP YOUR SECOND BRAIN");
  console.log("  " + "=".repeat(52));
  console.log("");

  // ---- Node version ----------------------------------------------------
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 18) {
    report("Node", "fail", `v${process.versions.node} is too old, needs 18 or newer`);
    return finish(null);
  }
  report("Node", "ok", `v${process.versions.node}`);

  // ---- Vault -----------------------------------------------------------
  const requested = process.argv[2];

  // Re-running setup with no argument must NOT invent a new vault. If they are
  // already set up, attach to the vault in the config. Defaulting to
  // ~/second-brain here silently repointed the config, the scheduled jobs, and
  // the desktop icon at an empty folder while a client's real vault sat
  // untouched somewhere else. Found live, 2026-08-23.
  let configured = null;
  try {
    const prev = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
    if (prev?.vault && fs.existsSync(prev.vault)) configured = prev.vault;
  } catch {}

  const vault = path.resolve(
    (requested || configured || path.join(os.homedir(), "second-brain")).replace(/^~(?=$|[/\\])/, os.homedir())
  );

  try {
    fs.mkdirSync(vault, { recursive: true });
    // The first interview deletes its own file when it is done. Bringing it
    // back into a vault that is in use would start the interview again, and
    // that rewrites their CLAUDE.md.
    const inUse = fs.existsSync(path.join(vault, "CLAUDE.md"));
    const added = copyTree(path.join(PLUGIN, "vault-template"), vault, inUse ? "BOOTSTRAP.md" : "");
    fs.writeFileSync(
      CONFIG,
      JSON.stringify({ vault, installed: new Date().toISOString() }, null, 2)
    );
    report("Vault", "ok", `${vault}${added ? ` (${added} starter files)` : " (already set up)"}`);
  } catch (err) {
    report("Vault", "fail", err.message);
    return finish(null);
  }

  // ---- Today's note ------------------------------------------------------
  try {
    const { ensureDaily } = await load("vault.mjs");
    ensureDaily(vault);
    report("Today's note", "ok", "created");
  } catch (err) {
    report("Today's note", "warn", err.message);
  }

  // ---- Daily jobs --------------------------------------------------------
  try {
    const { scheduleDaily } = await load("platform.mjs");
    // The jobs name a path with no version in it, so the next update cannot
    // strand them. See lib/run.mjs.
    const { RUNNER, installRunner, scheduleNotes } = await load("paths.mjs");
    const { jobOn } = await load("notes.mjs");
    installRunner({ repaired: true });
    const beat = scheduleDaily({
      label: "com.secondbrain.heartbeat",
      scriptPath: RUNNER,
      args: ["heartbeat"],
      hour: 7,
      minute: 30,
    });
    const reflect = scheduleDaily({
      label: "com.secondbrain.reflect",
      scriptPath: RUNNER,
      args: ["reflect"],
      hour: 22,
      minute: 0,
    });
    // After reflection, so the night's connection note rides along.
    const backup = scheduleDaily({
      label: "com.secondbrain.backup",
      scriptPath: RUNNER,
      args: ["backup"],
      hour: 22,
      minute: 20,
    });

    // Chat notes: every 15 minutes, all day. Left alone when somebody turned
    // them off, so running setup again never switches them back on.
    const notes = jobOn() ? scheduleNotes() : { ok: true, off: true };
    if (!notes.ok) report("Chat notes job", "warn", `could not schedule (${notes.detail}). Chats are still written down when they close and when the next one opens.`);
    else report("Chat notes job", "ok", notes.off ? "turned off by you, left off" : "every 15 minutes: a chat that goes quiet is written down by itself");

    if (beat.ok && reflect.ok && backup.ok)
      report("Daily jobs", "ok", "7:30am check-in, 10pm reflection, 10:20pm backup");
    else {
      // Not fatal. Everything else works without a scheduler, and a
      // student whose machine refuses scheduled tasks should still end up
      // with a functioning second brain plus a clear message.
      const why = [beat, reflect, backup].find((j) => !j.ok)?.detail;
      report(
        "Daily jobs",
        "warn",
        `could not schedule (${why}). Your brain still works, it just will not check in or back up on its own.`
      );
    }
  } catch (err) {
    report("Daily jobs", "warn", err.message);
  }

  // ---- Tools on PATH --------------------------------------------------
  try {
    const { ensureToolsOnPath } = await load("platform.mjs");
    const r = ensureToolsOnPath();
    report("Tools on PATH", r.ok ? "ok" : "warn", r.detail);
  } catch (err) {
    report("Tools on PATH", "warn", err.message);
  }

  // ---- Status bar + layout --------------------------------------------
  try {
    const s = await load("settings.mjs");
    const { statusCommand } = await load("paths.mjs");
    const before = s.readSettings();
    const { settings: after, changed } = s.applyDisplay(before, statusCommand());
    if (changed.length) {
      s.backup();
      s.writeSettings(after);
      report("Display", "ok", `${changed.join(" + ")} installed`);
    } else {
      report("Display", "ok", "status bar and layout already set");
    }
  } catch (err) {
    report("Display", "warn", err.message);
  }

  // ---- Desktop icon -------------------------------------------------
  try {
    const { createLauncher, hasWindowsTerminal } = await load("launcher.mjs");
    const res = createLauncher(vault);
    if (res.ok) {
      report("Desktop icon", "ok", `"${path.basename(res.file)}" on your Desktop`);
      if (process.platform === "win32" && !hasWindowsTerminal()) {
        report("Windows Terminal", "warn", res.note);
      }
    } else {
      report("Desktop icon", "warn", res.note);
    }
  } catch (err) {
    report("Desktop icon", "warn", err.message);
  }

  // ---- Search ------------------------------------------------------------
  try {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    fs.writeFileSync(
      path.join(PLUGIN, "package.json"),
      JSON.stringify({ name: "second-brain", private: true, type: "module" }, null, 2)
    );
    console.log("         installing search, this takes a minute the first time ...");
    // Windows: node 20.12+ refuses to execFile a .cmd without a shell (EINVAL),
    // so npm.cmd never runs and search silently never installs.
    execFileSync(npm, ["install", "--silent", "--no-audit", "--no-fund", "@huggingface/transformers"], {
      cwd: PLUGIN,
      stdio: "pipe",
      shell: process.platform === "win32",
    });
    report("Search", "ok", "installed");

    // Build the index now. Without this, /setup reports "installed", nothing
    // ever indexes, and /doctor tells them it sorts itself out overnight —
    // which nothing did. Day one should not be empty.
    try {
      const { reindex } = await load("search.mjs");
      console.log("         indexing your notes ...");
      const r = await reindex(vault);
      report("Search index", "ok", `${r.chunks} pieces across ${r.files} notes`);
    } catch (err) {
      report(
        "Search index",
        "warn",
        `model installed but indexing failed (${err.message}). Ask Claude to reindex later.`
      );
    }
  } catch (err) {
    // Print the real reason. A generic message here sent two people chasing a
    // retry that could never work.
    const why = (err.stderr?.toString() || err.message || "").trim().split("\n").slice(-2).join(" ");
    report(
      "Search",
      "warn",
      `could not install. Everything else works. Reason: ${why || "unknown"}`
    );
  }

  finish(vault);
}

function finish(vault) {
  console.log("");
  console.log("  " + "=".repeat(52));
  if (hardFail) {
    console.log("  Setup did not finish. Copy this screen and send it to Christopher.");
    console.log("");
    process.exitCode = 1;
    return;
  }
  console.log("  Your second brain is ready.");
  console.log("");
  console.log("  From now on, open your second brain either way:");
  console.log("    - Claude desktop app: the Code tab, with your vault folder");
  console.log(`      (${vault}) picked as the folder to work in.`);
  console.log("    - Or double-click \"Second Brain\" on your Desktop, which opens");
  console.log("      it in a terminal window. You never have to type a path.");
  console.log("");
  console.log("  Do that now. It will introduce itself and ask you a few questions.");
  console.log("");
  console.log("  If anything ever seems off, type  /doctor");
  console.log("");
}

main().catch((err) => {
  console.log("");
  console.log("  Unexpected problem: " + err.message);
  console.log("  Copy this screen and send it to Christopher.");
  console.log("");
  process.exitCode = 1;
});
