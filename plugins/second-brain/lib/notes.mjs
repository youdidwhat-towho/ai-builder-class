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
import { today, ensureDaily } from "./vault.mjs";
import { kitHome } from "./platform.mjs";

export const QUIET_MIN = 20; // a chat this quiet is written down
export const LONG_HOURS = 3; // and so is one that has run this long without a note
export const EVERY_MIN = 15; // how often the timed job looks
export const CALLS_A_DAY = 30; // short summaries in one day, at most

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
export const getNotes = () => json(switches());

export function setNotes(change) {
  fs.mkdirSync(kitHome(), { recursive: true });
  const next = { ...getNotes(), ...change };
  swap(switches(), JSON.stringify(next, null, 2) + "\n");
  return next;
}

export const jobOn = (s = getNotes()) => s.job !== "off";
export const summaryOn = (s = getNotes()) => jobOn(s) && s.summary !== "off";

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
 * Returns the daily note's path inside the vault.
 */
export function putBlock(vault, id, state, { topic, note, stopped, files = [], summary, plainWhy }) {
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
  const body = fs.readFileSync(file, "utf8");
  const i = body.lastIndexOf(open);
  const j = i < 0 ? -1 : body.indexOf(close, i);
  const old = j > i ? body.slice(i, j + close.length) : null;
  // Only the time on the last line moved: nothing to say again.
  const same = (a, b) => a.replace(/\d{1,2}:\d{2} [AP]M/g, "") === b.replace(/\d{1,2}:\d{2} [AP]M/g, "");
  if (old !== null && state.blockDay === today() && mark(old) === state.blockMark) {
    if (same(old, block)) return rel;
    if (fs.readFileSync(file, "utf8") !== body) return rel; // somebody is writing in it this second. Next time.
    swap(file, body.slice(0, i) + block + body.slice(j + close.length));
  } else {
    fs.appendFileSync(file, `${body.endsWith("\n") ? "" : "\n"}\n${block}\n`, "utf8");
  }
  Object.assign(state, { blockMark: mark(block), blockDay: today() });
  return rel;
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
