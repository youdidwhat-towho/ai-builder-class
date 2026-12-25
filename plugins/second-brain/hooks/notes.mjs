#!/usr/bin/env node
// Chat notes, on a timer. The fourth job, beside the check-in, the reflection
// and the backup.
//
//   notes                  every 15 minutes: write down any chat that has been
//                          quiet for 20 minutes or has run for 3 hours, and
//                          give each note its short summary
//   notes status           what is on, and when it last ran
//   notes off | on         all of it. Off also takes the timed job away.
//   notes summary off|on   only the short summary, the one part that uses the
//                          person's Claude plan
//
// It runs outside every chat, so a window left open all afternoon still gets
// its note. It writes only inside the person's own vault and the kit's folder
// under ~/.claude, and it sends nothing anywhere.
//
// lib/memory.mjs does the work. This is the door.

import { vaultPath } from "../lib/vault.mjs";
import { sweep } from "../lib/memory.mjs";
import { EVERY_MIN, getNotes, setNotes, getHealth, jobOn, summaryOn } from "../lib/notes.mjs";
import { unschedule, scheduleExists } from "../lib/platform.mjs";
import { NOTES_JOB, scheduleNotes } from "../lib/paths.mjs";

function status() {
  const s = getNotes();
  const h = getHealth();
  const ago = (iso) => (iso ? `${Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))} minutes ago` : "not yet");
  console.log(`Chat notes: ${jobOn(s) ? "on" : "off"}. The timed job last ran: ${ago(h.timer)}.`);
  console.log(`Short summaries: ${summaryOn(s) ? "on (each one is a small Claude call on your own plan)" : "off"}.${h.summary?.state === "failed" ? ` The last one could not be written: ${h.summary.why}.` : ""}`);
  const c = s.calls?.day ? `${s.calls.n} on ${s.calls.day}` : "none yet";
  console.log(`Short summaries asked for on the last day it ran: ${c}.`);
}

async function main() {
  const [what, how] = process.argv.slice(2);
  if (what === "status") return status();
  if (what === "off") {
    const was = getNotes();
    setNotes({ job: "off" }, { said: true });
    if (was.scheduled) unschedule(NOTES_JOB);
    // Said as it is: the switch is what stops the work, and the scheduler may still have refused.
    const left = was.scheduled && scheduleExists(NOTES_JOB);
    return console.log(
      "Chat notes are off. A chat is still written down when it closes, the way it was before. Nothing was deleted." +
        (left ? " This computer would not take the timed job away, so it still starts every 15 minutes. It stops at once each time and writes nothing." : "")
    );
  }
  if (what === "on") {
    setNotes({ job: "on" }, { said: true });
    const r = scheduleNotes();
    return console.log(
      r.ok
        ? `Chat notes are on. The job looks every ${EVERY_MIN} minutes.`
        : `Chat notes are on, but the timed job could not be put in place (${r.detail}). Until it is, a chat is written down when it closes and when the next one opens.`
    );
  }
  if (what === "summary" && (how === "off" || how === "on")) {
    setNotes({ summary: how }, { said: true });
    return console.log(how === "off" ? "Short summaries are off. Notes are the plain record now, and nothing uses your Claude plan." : "Short summaries are on. Each one is a small Claude call on your own plan.");
  }
  if (what) throw new Error(`"${what}" is not something this job knows. Try: status, on, off, summary on, summary off`);
  const vault = vaultPath();
  if (!vault) throw new Error("no vault configured");
  if (!jobOn()) return console.log("notes: turned off");
  const r = await sweep(vault, "", { timer: true });
  console.log(r ? `notes: wrote ${r.wrote}, short summary ${r.summary?.state || "not needed"}` : "notes: another run is on it");
}

main().catch((err) => {
  console.error("notes failed: " + err.message);
  process.exitCode = 1;
});
