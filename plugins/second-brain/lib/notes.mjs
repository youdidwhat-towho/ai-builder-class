// Chat notes that write themselves: the switches, the block in the daily
// note, the health stamp, and what the next chat is told.
//
// lib/memory.mjs decides when a chat is written down. This file is where the
// short version of it goes, and how the next chat finds it.
//
// Everything here stays inside the person's own vault and the kit's own folder
// under ~/.claude. Nothing is sent anywhere.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { today, ensureDaily, dailyLock, takeTurn, again } from "./vault.mjs";
import { kitHome } from "./platform.mjs";

export const QUIET_MIN = 20; // a chat this quiet is written down
export const LONG_HOURS = 3; // and so is one that has run this long without a note
export const EVERY_MIN = 15; // how often the timed job looks

const mark = (t) => createHash("sha1").update(t).digest("hex");
const squash = (s) => String(s || "").replace(/\s+/g, " ").trim();
const cut = (s, n) => (s.length > n ? s.slice(0, n).trimEnd() + "..." : s);

function swap(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

const json = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch {
    return {};
  }
};

/* ---------- the two switches ---------- */

const switches = () => path.join(kitHome(), "notes.json");

/** { job: "off"?, summary: "off"?, told: {...}, claude: path?, calls: { day, n } } */
export function getNotes() {
  try {
    return JSON.parse(fs.readFileSync(switches(), "utf8")) || {};
  } catch (err) {
    // No file yet is the normal start. A file that cannot be read is not: then
    // nobody knows whether the summary was turned off, so it counts as off.
    return err.code === "ENOENT" ? {} : { broken: true };
  }
}

/**
 * Change the switches. One at a time: the timed job keeps its own counts in
 * this file, and without turns it could put back a copy from before the
 * person said "off".
 */
export function setNotes(change, { said = false } = {}) {
  return turn(() => {
    const cur = getNotes();
    // A file that cannot be read is replaced only when the person says what
    // they want (`said`). Anything the kit notes down by itself waits, so it
    // can never switch the summary back on by writing a fresh file.
    if (cur.broken && !said) return cur;
    // Nobody knows what the unreadable file said about the summary. It stays
    // off until the person turns it on in so many words.
    return write(cur.broken ? { summary: "off" } : cur, change);
  });
}

function turn(fn) {
  fs.mkdirSync(kitHome(), { recursive: true });
  const back = takeTurn(path.join(kitHome(), "settings.lock"), { wait: 4000, stale: 3000 });
  try {
    return fn(!!back);
  } finally {
    if (back) back();
  }
}

function write(cur, change) {
  const next = { ...cur, ...change };
  delete next.broken;
  swap(switches(), JSON.stringify(next, null, 2) + "\n");
  return next;
}

/**
 * Start one short summary, if they are still on. The switch is read, the call
 * is counted and the call is started all in one turn, the same turn "summary
 * off" has to take. So "off" either comes first and no call goes out, or it
 * comes after a call that had already left. Returns what `start` returns, or
 * null when nothing was started.
 */
export function ifSummaryOn(start, count = true) {
  return turn((mine) => {
    const cur = getNotes();
    if (!mine || !summaryOn(cur)) return null;
    if (count) write(cur, { calls: { day: today(), n: (cur.calls?.day === today() ? cur.calls.n : 0) + 1 } });
    return start();
  });
}

export const jobOn = (s = getNotes()) => s.job !== "off";
/** The one part that uses the person's plan. Off whenever it is not known to be on. */
export const summaryOn = (s = getNotes()) => jobOn(s) && s.summary !== "off" && !s.broken;

/* ---------- is it running ---------- */

const healthFile = () => path.join(kitHome(), "notes-health.json");

/** { at, timer?, wrote, summary: { state, why?, at } } */
export const getHealth = () => json(healthFile());

export function stampHealth(change) {
  fs.mkdirSync(kitHome(), { recursive: true });
  swap(healthFile(), JSON.stringify({ ...getHealth(), ...change, at: new Date().toISOString() }) + "\n");
}

/**
 * One line for the greeting, and what Claude runs if the person asks to
 * switch something. A reason the short summary could not be written is said
 * once, then only /doctor repeats it.
 */
export function notesLines(runner) {
  const s = getNotes();
  const h = getHealth();
  const how = `node ${JSON.stringify(runner)} notes`;
  if (!jobOn(s)) return [`Chat notes: turned off. A chat is still written down when it closes. To turn them back on, run: ${how} on`];
  const lines = [];
  const days = h.timer ? (Date.now() - new Date(h.timer).getTime()) / 86_400_000 : 0;
  if (days > 1.08) lines.push(`Chat notes: THE TIMED JOB LAST RAN ${Math.round(days)} day(s) AGO. It has stopped, so a chat is written down only when it closes or the next one opens. Run /doctor.`);
  else lines.push(`Chat notes: ${h.at ? "running" : "not running yet"}. Every chat is written down by itself, into today's daily note.`);
  const sum = h.summary || {};
  if (!summaryOn(s)) lines.push(`Short summaries: turned off, so notes are the plain record. To turn them on, run: ${how} summary on`);
  else {
    let line = `Short summaries: on. Each one is a small Claude call on the owner's own plan. If the owner asks to turn that off, run: ${how} summary off (all chat notes off: ${how} off).`;
    if (sum.state === "failed" && sum.why && s.told?.why !== sum.why) {
      line += ` The last one could not be written: ${sum.why}. The plain record was kept instead and nothing is lost. Tell the owner once, in one plain line.`;
      setNotes({ told: { ...s.told, why: sum.why } });
    }
    lines.push(line);
  }
  return lines;
}

/* ---------- the block in the daily note ---------- */

const clock = (ms) => {
  const d = new Date(ms);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;
};

/**
 * Put this chat's short block into today's daily note, or bring the one that
 * is there up to date. One block per chat per day, between two marks.
 *
 * A block somebody has changed is theirs now: it is left as it is and a new one
 * goes below it. Nothing else in the daily note is touched.
 *
 * Nothing else in the note is written over either: see rewrite() below. `gap`
 * is for the tests.
 *
 * Returns the daily note's path inside the vault.
 */
export function putBlock(vault, id, state, { topic, note, stopped, files = [], summary, plainWhy }, gap) {
  const short = id.slice(0, 8);
  const [open, close] = [`<!-- chat ${short} -->`, `<!-- /chat ${short} -->`];
  const link = `[[${path.basename(note, ".md")}]]`;
  const at = clock(Date.now());
  const lines = [open, `## Chat: ${topic}`, ""];
  if (summary) lines.push(summary, "", `Short summary by Claude, ${at}. Nobody has checked it. The full record, with who said what: ${link}`);
  else {
    lines.push(stopped ? `- **Where it stopped** (Claude's last message, not checked): ${cut(squash(stopped), 500)}` : "- **Where it stopped:** Claude had not answered yet.");
    if (files.length) lines.push(`- **Files it changed:** ${files.slice(0, 8).join(", ")}${files.length > 8 ? `, and ${files.length - 8} more` : ""}`);
    lines.push(`- **Full record**, with who said what: ${link}`, "", `Plain record, ${at}. Written down by itself.${plainWhy ? ` No short summary this time: ${plainWhy}.` : ""}`);
  }
  lines.push(close);
  const block = lines.join("\n");
  const rel = `daily/${today()}.md`;
  const file = ensureDaily(vault);
  const find = (body) => {
    const i = body.lastIndexOf(open);
    const j = i < 0 ? -1 : body.indexOf(close, i);
    return { i, j, old: j > i ? body.slice(i, j + close.length) : null };
  };
  // Only the time on the block's own last line moved: nothing to say again. A time inside what was said is news.
  const untimed = (t) => t.replace(/((?:Short summary by Claude|Plain record), )\d{1,2}:\d{2} [AP]M/g, "$1");
  const same = (a, b) => untimed(a) === untimed(b);
  // In turn with the kit's other writers of this note. When the turn does not
  // come, nothing is written and nothing is remembered, so the next look does it.
  const wrote = dailyLock(() => {
    for (let n = 0; n < 3; n++) {
      const body = fs.readFileSync(file, "utf8");
      const { old } = find(body);
      const ours = old !== null && state.blockDay === today() && mark(old) === state.blockMark;
      if (!ours) {
        again(() => fs.appendFileSync(file, `${body.endsWith("\n") ? "" : "\n"}\n${block}\n`, "utf8")); // adding to the end never writes over anything
        return true;
      }
      if (same(old, block)) return false;
      const done = rewrite(
        file,
        (now) => {
          const at = find(now);
          return at.old !== null && mark(at.old) === state.blockMark ? now.slice(0, at.i) + block + now.slice(at.j + close.length) : null;
        },
        gap
      );
      if (done) return true;
    }
    return false;
  });
  if (wrote) Object.assign(state, { blockMark: mark(block), blockDay: today() });
  return rel;
}

/** A whole file through one open handle, from its start, however often it is asked. */
function all(fd) {
  const buf = Buffer.alloc(Number(fs.fstatSync(fd).size));
  let got = 0;
  while (got < buf.length) {
    const n = fs.readSync(fd, buf, got, buf.length - got, got);
    if (!n) break;
    got += n;
  }
  return buf.toString("utf8", 0, got);
}

/**
 * Write a note again without writing over what somebody else just put in it.
 * `make` is given the note's text and returns the new text, or null to leave
 * it. Returns true when the new text is in place.
 *
 * The kit's own writers take turns (dailyLock). This is for everybody else: the
 * person typing in the note, and Claude adding a capture with its own tools.
 *
 *   - The note is looked at one last time just before the new one takes its
 *     place. If it changed, the work starts again from what it holds now.
 *   - The old note is kept open across that step. Whatever was written into it
 *     in that instant is still readable there: a line added to its end is
 *     carried over, and anything else means theirs is the newer text, so the
 *     change is made again on top of it.
 *
 * What is left: a program that swaps a whole new file into place in the same
 * instant, between the last look and the step itself. Those two are one after
 * the other with nothing between them. On Windows the old note cannot be kept
 * open across the step, so there the last look is all there is.
 *
 * `gap` is for the tests: it is called at that instant.
 */
export function rewrite(file, make, gap) {
  const tmp = `${file}.${process.pid}.tmp`;
  const drop = () => fs.rmSync(tmp, { force: true });
  let theirs = null; // text that is newer than what the file holds, after a step that lost it
  let ours = null; // and what this put in its place
  for (let n = 0; n < 4; n++) {
    let fd = fs.openSync(file, "r");
    try {
      const held = all(fd);
      // After a step that lost their text: theirs, and whatever was added to ours since.
      const added = theirs !== null && ours !== null && held.startsWith(ours) ? held.slice(ours.length) : "";
      const next = make(theirs === null ? held : theirs + added);
      if (next === null) {
        // Their text cannot take the change, and the file holds ours without
        // theirs. Put theirs back exactly as it was. The caller starts again.
        // Whatever was added to ours since then goes along.
        if (theirs !== null && ours !== null && held.startsWith(ours)) {
          fs.closeSync(fd);
          fd = null;
          fs.writeFileSync(tmp, theirs + added, "utf8");
          if (fs.readFileSync(file, "utf8") === held) fs.renameSync(tmp, file);
        }
        return false;
      }
      if (next === held) return true;
      fs.writeFileSync(tmp, next, "utf8");
      const still = () => String(fs.statSync(file, { bigint: true }).ino) === String(fs.fstatSync(fd, { bigint: true }).ino) && all(fd) === held;
      if (!still()) {
        drop();
        continue;
      }
      if (gap) gap();
      try {
        fs.renameSync(tmp, file);
      } catch (err) {
        if (!/^(EPERM|EACCES|EBUSY)$/.test(err.code)) throw err;
        // Windows will not put a file in the place of one that is held open.
        fs.closeSync(fd);
        fd = null;
        if (fs.readFileSync(file, "utf8") !== held) {
          drop();
          continue;
        }
        fs.renameSync(tmp, file);
        return true;
      }
      const was = all(fd); // the note we replaced, as it was when it was replaced
      if (was === held) return true;
      if (was.startsWith(held) && theirs === null) {
        fs.appendFileSync(file, was.slice(held.length), "utf8");
        return true;
      }
      theirs = was;
      ours = next;
    } finally {
      if (fd !== null) fs.closeSync(fd);
      drop();
    }
  }
  return false;
}

/* ---------- what the next chat is told ---------- */

const when = (ms) => {
  const day = (d) => today(new Date(d));
  if (day(ms) === today()) return `today ${clock(ms)}`;
  if (day(ms) === day(Date.now() - 86_400_000)) return `yesterday ${clock(ms)}`;
  const d = new Date(ms);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${d.getMonth() + 1}/${d.getDate()}`;
};

const section = (text, heading) => (text.match(new RegExp(`^##+[ \\t]*${heading}\\b[^\\n]*\\n([\\s\\S]*?)(?=^#{1,6}[ \\t]|$(?![\\s\\S]))`, "im")) || [])[1] || "";
const bullets = (text) => text.split("\n").map((l) => l.match(/^\s*(?:[-*]|\d+\.)\s+(?:\[[ x]\]\s*)?(\S.*)$/)?.[1]).filter(Boolean);

/**
 * Where the last few chats stopped, newest first: the notes the second brain
 * wrote by itself and the ones the person asked for. A bounded read, because
 * the greeting is timed.
 */
export function lastStops(vault, skipSession = "", max = 3) {
  const dir = path.join(vault, "daily");
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => /^\d{4}-\d{2}-\d{2}-.+\.md$/.test(n));
  } catch {
    return [];
  }
  const newest = names
    .map((n) => ({ n, at: fs.statSync(path.join(dir, n)).mtimeMs }))
    .filter((f) => Date.now() - f.at < 7 * 86_400_000)
    .sort((a, b) => b.at - a.at)
    .slice(0, 8);
  const out = [];
  for (const { n, at } of newest) {
    if (out.length >= max) break;
    const text = fs.readFileSync(path.join(dir, n), "utf8").slice(0, 12_000).replace(/\r\n/g, "\n"); // a note saved on Windows
    const front = (text.match(/^---\n([\s\S]*?)\n---/) || [])[1] || "";
    if (!/^tags:.*\bsession\b/m.test(front)) continue;
    const field = (k) => (front.match(new RegExp(`^${k}:[ \\t]*(.+)$`, "m")) || [])[1]?.trim() || "";
    if (skipSession && field("session") === skipSession.slice(0, 8)) continue;
    const topic = field("topic") || (text.match(/^# (.+)$/m) || [])[1] || n.slice(11, -3);
    const lines = [];
    if (/saved-automatically/.test(front)) {
      const sum = section(text, "Short summary");
      const part = (h) => bullets((sum.match(new RegExp(`\\*\\*${h}:?\\*\\*:?([\\s\\S]*?)(?=\\n\\*\\*|\\n\\n|$)`, "i")) || [])[1] || "");
      if (sum && (part("Open").length || part("Whose move").length)) {
        if (part("Open").length) lines.push(`Open: ${part("Open").slice(0, 3).join("; ")}`);
        if (part("Whose move").length) lines.push(`Whose move: ${part("Whose move").slice(0, 2).join("; ")}`);
        lines.push("(from Claude's short summary of that chat, not checked)");
      } else {
        const last = (section(text, "Where it stopped").match(/\*\*Claude, last message:\*\*\s*(.+)/) || [])[1];
        lines.push(last ? `Claude's last message (not checked, and not the owner's words): ${last}` : "It stopped before Claude answered.");
      }
    } else {
      const open = bullets(section(text, "Open")).slice(0, 2);
      const next = bullets(section(text, "Handoff")).slice(0, 2);
      if (open.length) lines.push(`Open: ${open.join("; ")}`);
      if (next.length) lines.push(`Start here: ${next.join("; ")}`);
      if (!lines.length) continue;
      lines.push("(a note the owner asked for)");
    }
    out.push({ topic: cut(squash(topic), 60), when: when(at), lines: lines.map((l) => cut(squash(l), 300)), rel: `daily/${n}` });
  }
  return out;
}
