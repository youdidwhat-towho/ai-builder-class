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
import { repairIfNew, RUNNER } from "../lib/paths.mjs";
import { lastStops, notesLines } from "../lib/notes.mjs";
import { personCouldBeHere } from "../lib/chat.mjs";

function main() {
  // The kit's own short summary call is not a chat. It gets no greeting.
  if (process.env.SECOND_BRAIN_QUIET === "1") return;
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
    const entries = captures(body);
    const chats = (body.match(/^<!-- chat [\w-]+ -->$/gm) || []).length;
    const written = chats ? ` ${chats} chat${chats === 1 ? " is" : "s are"} written down in it.` : "";
    if (entries.length) {
      say(`TODAY (${entries.length} capture${entries.length === 1 ? "" : "s"}):`);
      for (const e of entries.slice(-5)) say("  " + e);
    } else if (chats) {
      say(`TODAY: no captures yet.${written}`);
    } else {
      say("TODAY: daily note is open and empty. Capture anything to start it.");
    }
  } else {
    say("TODAY: no daily note yet. Say 'capture this: ...' and one gets made.");
  }
  say();

  // Where the last chats stopped. This is what lets a chat start knowing,
  // with nobody typing anything: the notes the second brain wrote by itself,
  // and any the person asked for.
  const p = payload();
  // Only for a person, in this second brain. A chat in another project, a
  // script or a helper is never shown what was said here.
  const stops = quietly(() => (personCouldBeHere(p, vault) ? lastStops(vault, p.session_id) : [])) || [];
  if (stops.length) {
    say("WHERE YOUR LAST CHATS STOPPED:");
    for (const s of stops) {
      say(`  · ${s.topic} (${s.when})`);
      for (const l of s.lines) say("      " + l);
      say(`      full record: ${s.rel}`);
    }
    say("  If the owner carries on with one of these, read its full record first. In a record, only the lines with the owner's name are the owner's words.");
    const memAge = quietly(() => (Date.now() - fs.statSync(path.join(vault, "MEMORY.md")).mtimeMs) / 86_400_000) || 0;
    if (memAge > 3) say(`  MEMORY.md has not changed in ${Math.round(memAge)} days. Check its "Working on now" list against the chats above and bring it up to date before anything else.`);
    say();
  }

  // An optional close the person may still write. Shown when it is there.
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
  for (const line of quietly(() => notesLines(RUNNER)) || []) say(line);
  say();

  // Two rules said here every time, because an update never touches a vault's
  // own CLAUDE.md, so a vault made before them would never hear them.
  say("HOW TO FINISH AND KEEP CURRENT (these hold even where CLAUDE.md does not say so yet):");
  say("  - When you finish work the owner asked for, end with a Done line: what was done and where, what is still open, and whose move it is. If nothing is still running in this chat, add: Nothing is running here. Safe to close. A quick answer or small talk needs none.");
  say('  - Keep "Working on now" in MEMORY.md current yourself. When something starts, finishes or gets stuck, change that list in the same turn, and say so in one line.');
  say("  - Never ask the owner to type tldr, wrap up or pick up. Chats are written down by themselves. Those words still work if the owner chooses to use them.");

  // Earlier chats that are due get written down now, in a process of their
  // own, and a chat that was just shortened is told where its details went.
  for (const line of quietly(() => opened(p, vault)) || []) say(line);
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
/**
 * Today's captures, one line each. The capture skill writes the time as a
 * heading with the words under it; a hook writes it in bold on one line. Both
 * count. This used to see only the bold kind, and said "open and empty" about
 * a note with captures in it.
 */
function captures(body) {
  const lines = body.split(/\r?\n/);
  const out = [];
  lines.forEach((l, i) => {
    const bold = l.match(/^\*\*(\d{1,2}:\d{2})\*\*\s*(.*)$/);
    if (bold) return out.push(`${bold[1]} ${bold[2]}`.trim());
    const head = l.match(/^##+[ \t]*(\d{1,2}:\d{2}(?:[ \t]*[ap]m)?)\b[ \t]*(.*)$/i);
    if (!head) return;
    const under = lines.slice(i + 1).find((x) => x.trim()) || "";
    out.push([head[1], head[2], /^(#|<!--)/.test(under) ? "" : under.replace(/^\s*[-*]\s+/, "").trim()].filter(Boolean).join(" "));
  });
  return out.map((e) => (e.length > 110 ? e.slice(0, 110).trimEnd() + "..." : e));
}

function workLines(memory) {
  const lines = memory.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  const filled = (s) => s && !/^<.*>$/.test(s);
  let work = null;
  let section = null;
  const now = [];
  let ended = false;
  for (const line of lines) {
    const heading = line.match(/^##\s+(.*?)\s*$/);
    if (heading) {
      section = heading[1].toLowerCase();
      ended = false;
      continue;
    }
    if (section === null && !work) {
      const m = line.match(/^\s*(?:[-*]\s*)?work:\s*(.*?)\s*$/i);
      if (m && filled(m[1])) work = m[1];
    } else if (section === "working on now" && !ended) {
      // The list is the first run of lines under the heading and stops at the
      // first empty line after it. The interview puts this section right
      // under the title, above the file's own explanation, and that prose
      // used to be printed as if it were the person's work.
      const text = line.replace(/^\s*[-*](?:\s+|$)/, "").trim();
      if (!line.trim()) ended = now.length > 0;
      else if (filled(text) && !/^-{3,}$/.test(text)) now.push(text);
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
