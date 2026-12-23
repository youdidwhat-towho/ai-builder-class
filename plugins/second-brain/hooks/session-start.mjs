#!/usr/bin/env node
// SessionStart hook. The reason the vault feels alive instead of empty.
//
// Runs every time a Claude session opens and prints the student's own
// state into the context. Without this, a new vault is a folder tree
// that waits to be typed at. With it, the first thing they see is their
// own name, their own open work, and what they said yesterday.
//
// Must stay well under the 10s hook timeout and must never throw. A hook
// that crashes takes the session's first impression with it.

import fs from "node:fs";
import path from "node:path";
import {
  vaultPath,
  today,
  daysAgo,
  dailyFile,
  listNotes,
  titleOf,
  read,
  backupState,
} from "../lib/vault.mjs";
import { opened } from "./memory.mjs";
import { repairIfNew } from "../lib/paths.mjs";

function main() {
  const vault = vaultPath();
  if (!vault) {
    console.log(
      "No second brain found yet. Run the installer, or tell Claude where your vault is."
    );
    return;
  }

  const out = [];
  const say = (s = "") => out.push(s);

  // Who they are. Written by the onboarding interview into MEMORY.md.
  const memory = read(vault, "MEMORY.md");
  // [ \t]* not \s*: \s matches newlines, so an empty "- name:" line
  // swallowed the line break and captured "- work:" as the person's name.
  const nameMatch = memory.match(/^[ \t]*[-*]?[ \t]*name:[ \t]*(\S.*)$/im);
  const name = nameMatch ? nameMatch[1].trim() : null;

  say("=== YOUR SECOND BRAIN ===");
  say(name ? `${greeting()}, ${name}. Today is ${today()}.` : `${greeting()}. Today is ${today()}.`);
  // Their work and what is on their plate, so the session opens knowing who it
  // is working for. Nothing else in MEMORY.md is printed here.
  const { work, now } = workLines(memory);
  if (work) say(`YOUR WORK: ${work}`);
  if (now.length) {
    say("WORKING ON NOW:");
    for (const line of now.slice(0, 5)) say("  " + line);
    if (now.length > 5) say(`  (${now.length - 5} more in MEMORY.md)`);
  }
  say();

  // Today's captures. This is the single capture door, so it is the
  // first thing that matters.
  const todayFile = dailyFile(vault, today());
  if (fs.existsSync(todayFile)) {
    const body = fs.readFileSync(todayFile, "utf8");
    const entries = body.split("\n").filter((l) => /^\*\*\d{2}:\d{2}\*\*/.test(l));
    if (entries.length) {
      say(`TODAY (${entries.length} capture${entries.length === 1 ? "" : "s"}):`);
      for (const e of entries.slice(-5)) say("  " + e.replace(/\*\*/g, ""));
    } else {
      say("TODAY: daily note is open and empty. Capture anything to start it.");
    }
  } else {
    say("TODAY: no daily note yet. Say 'capture this: ...' and one gets made.");
  }
  say();

  // Yesterday's close. This is what makes /pickup work, and saying it
  // out loud teaches the dependency without a lecture.
  const yFile = dailyFile(vault, daysAgo(1));
  if (fs.existsSync(yFile)) {
    const y = fs.readFileSync(yFile, "utf8");
    // "Tomorrow starts here" is what end-of-day writes. This used to look for
    // a bare "Tomorrow", so the list never showed.
    const tomorrow = y.match(/^##+[ \t]*Tomorrow\b[^\n]*\n([\s\S]*?)(?=^#{1,6}\s|$(?![\s\S]))/im);
    if (tomorrow) {
      say("YOU SAID YOU'D DO TODAY:");
      for (const line of tomorrow[1].trim().split("\n").slice(0, 4)) {
        if (line.trim()) say("  " + line.trim());
      }
      say();
    }
  }

  // Open work, counted not listed. A count is scannable, a list is noise.
  const counts = [
    ["project", listNotes(vault, "projects").length],
    ["person", listNotes(vault, "people").length],
  ].filter(([, n]) => n > 0);
  if (counts.length) {
    const plural = (word, n) =>
      n === 1 ? word : word === "person" ? "people" : word + "s";
    say(
      "IN THE VAULT: " +
        counts.map(([k, n]) => `${n} ${plural(k, n)}`).join("  ·  ")
    );
    say();
  }

  // Connections the compiler found overnight. The payoff for reflection
  // running on a schedule instead of on demand.
  const conns = listNotes(vault, "connections")
    .map((f) => ({ f, m: fs.statSync(f).mtimeMs }))
    .sort((a, b) => b.m - a.m)
    .slice(0, 3);
  if (conns.length) {
    say("YOUR BRAIN CONNECTED THESE:");
    for (const c of conns) say("  · " + titleOf(c.f));
    say();
  }

  // Coaching. Said here, every session, because a skill that is only
  // mentioned in CLAUDE.md gets skipped. This line reaches people whose
  // vault predates the coaching log, since updates never touch the vault.
  const coachLog = read(vault, "reference/coaching-log.md");
  const section = (h) => {
    const m = coachLog.match(new RegExp(`##\\s*${h}\\s*\\n([\\s\\S]*?)(\\n##|$)`, "i"));
    return m ? m[1].split("\n").filter((l) => /^\s*[-*]\s+\S/.test(l)).length : 0;
  };
  say(
    "COACHING: on. Load the coaching-callouts skill now and read reference/coaching-log.md" +
      (coachLog
        ? ` (${section("Learning")} learning, ${section("Graduated")} graduated).`
        : " (not started yet, create it the first time you teach something).")
  );
  say();

  // Heartbeat health, in front of them rather than buried in a log.
  // A silent heartbeat is worse than none, so a stale one says so here.
  say(heartbeatLine(vault));
  say(backupLine(vault));

  // An earlier chat that ended without a goodbye gets written down now, and a
  // chat that was just shortened is told where its details went.
  for (const line of quietly(() => opened(payload(), vault)) || []) say(line);
  quietly(repairIfNew);

  console.log(out.join("\n"));
}

/** What Claude Code says about this chat. Empty when run by hand. */
function payload() {
  try {
    return process.stdin.isTTY ? {} : JSON.parse(fs.readFileSync(0, "utf8"));
  } catch {
    return {};
  }
}

/** The greeting comes first. Nothing extra may cost them that. */
function quietly(fn) {
  try {
    return fn();
  } catch {
    return null;
  }
}

/**
 * The "work:" line and the "Working on now" section of MEMORY.md.
 *
 * "work:" counts only above the first ## heading, where the interview writes
 * it, so a decision parked further down is never mistaken for it. Comments,
 * empty bullets and unfilled <placeholders> are not answers.
 */
function workLines(memory) {
  const lines = memory.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  const filled = (s) => s && !/^<.*>$/.test(s);
  let work = null;
  let section = null;
  const now = [];
  for (const line of lines) {
    const heading = line.match(/^##\s+(.*?)\s*$/);
    if (heading) {
      section = heading[1].toLowerCase();
      continue;
    }
    if (section === null && !work) {
      const m = line.match(/^\s*(?:[-*]\s*)?work:\s*(.*?)\s*$/i);
      if (m && filled(m[1])) work = m[1];
    } else if (section === "working on now") {
      const text = line.replace(/^\s*[-*](?:\s+|$)/, "").trim();
      if (filled(text) && !/^-{3,}$/.test(text)) now.push(text);
    }
  }
  return { work, now };
}

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return "Morning";
  if (h < 17) return "Afternoon";
  return "Evening";
}

/** Reports staleness in plain words. Quiet failure is the enemy. */
function heartbeatLine(vault) {
  const beat = path.join(vault, ".heartbeat");
  try {
    const last = fs.statSync(beat).mtimeMs;
    const hours = (Date.now() - last) / 3_600_000;
    if (hours < 26) return "Heartbeat: running.";
    return `Heartbeat: LAST RAN ${Math.round(hours / 24)} day(s) AGO. It has stopped. Ask Claude to fix the heartbeat.`;
  } catch {
    return "Heartbeat: not running yet.";
  }
}

/** Where the vault was last night. Silence here would be the failure. */
function backupLine(vault) {
  const s = backupState(vault);
  if (!s) return "Backup: has not run yet.";
  const age = (iso) => Math.round((Date.now() - new Date(iso).getTime()) / 3_600_000);
  if (s.state === "failed") {
    return `Backup: FAILED last night (${s.error || "unknown reason"}). Your notes are only on this machine until it is fixed. Run /doctor.`;
  }
  if (s.state === "local") {
    return "Backup: saved on this machine only. No online copy is connected yet.";
  }
  const h = age(s.pushedAt || s.at);
  if (h < 30) return `Backup: online copy is current (${h}h ago).`;
  return `Backup: online copy is ${Math.round(h / 24)} day(s) old. The nightly job may have stopped. Run /doctor.`;
}

try {
  main();
} catch (err) {
  // Never let a context hook kill the session.
  console.log("Second brain context unavailable: " + err.message);
}
