// The four things that keep a chat from being lost.
//
//   after every turn       the notes this chat changed are saved to history
//   when a chat gets full  it finishes, saves, and says how to carry on in a
//                          new one. Once per chat, never twice.
//   when a chat closes     what mattered is written down, unless the person
//                          already wrote it up
//   before Claude shortens a long chat, the same, so nothing goes with it
//
// Since 3.12.0 a chat does not have to close for that. A timed job looks every
// 15 minutes and writes down any chat that has been quiet for 20 minutes or has
// run for 3 hours, and every note gets a short block in today's daily note.
//
// The notes are written from the chat's own record, by this file, with no
// model asked. The one exception is the short summary (lib/summary.mjs): one
// small Claude call per note, on the person's own plan, which can be switched
// off and falls back to the plain record whenever it cannot run.
//
// It runs in one place: a chat a person opened in their second brain folder.
// See personCouldBeHere() for how it tells. Nothing here can send, click,
// block a step or stop one. The full-chat message waits until Claude has
// finished its turn by itself and nothing is left running behind it.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { today, now, read, ledger, takeTurn } from "./vault.mjs";
import { kitHome } from "./platform.mjs";
import { saveFiles, hideKeys } from "./git.mjs";
import { personCouldBeHere, personOpenedIt, readChat, leftover, touchedSince, fullness, squash, cut } from "./chat.mjs";
import { QUIET_MIN, LONG_HOURS, getNotes, setNotes, jobOn, summaryOn, ifSummaryOn, stampHealth, putBlock, rewrite } from "./notes.mjs";
import { findClaude, summaryInput, promptFor, askClaude, checkSummary, outsideIn, withoutQuotes } from "./summary.mjs";

const DAY = 86_400_000;

/* ---------- what is remembered about each chat ---------- */

const chatsDir = () => path.join(kitHome(), "chats");
const stateFile = (id) => path.join(chatsDir(), `${id}.json`);
const mark = (text) => createHash("sha1").update(text).digest("hex");
const goodId = (id) => /^[\w-]{8,80}$/.test(id || "");

function getState(id) {
  try {
    return JSON.parse(fs.readFileSync(stateFile(id), "utf8"));
  } catch {
    return {};
  }
}

/**
 * Write a chat's bookkeeping. With `before`, what this writer started from,
 * only what it changed is written, on top of whatever is there now. So a
 * writer that could not wait its turn never puts an older copy of somebody
 * else's fields back.
 */
function putState(id, state, before = null) {
  if (before) {
    const now = getState(id);
    for (const k of new Set([...Object.keys(before), ...Object.keys(state)])) {
      if (JSON.stringify(before[k]) === JSON.stringify(state[k])) continue;
      if (k in state) now[k] = state[k];
      else delete now[k];
    }
    state = now;
  }
  fs.mkdirSync(chatsDir(), { recursive: true });
  const tmp = `${stateFile(id)}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state), "utf8");
  fs.renameSync(tmp, stateFile(id));
}

/**
 * One writer per chat at a time. The timed job and a chat's own hooks both
 * keep this chat's bookkeeping, and whoever wrote second used to win.
 *
 * A hook, and a chat that is opening, wait a moment and then go ahead anyway,
 * because the chat matters more. Whoever goes ahead without its turn writes
 * only the fields it changed (putState). The job does not wait: it comes back
 * in 15 minutes.
 */
function held(id, waitMs, fn, must = false) {
  const back = takeTurn(path.join(chatsDir(), `${id}.lock`), { wait: waitMs, stale: 120_000 });
  if (!back && must) return undefined;
  try {
    return fn();
  } finally {
    if (back) back();
  }
}

/** Is this a chat the memory features may touch? */
export function mine(p, vault) {
  if (!goodId(p.session_id) || !personCouldBeHere(p, vault)) return false;
  if (!p.transcript_path || !fs.existsSync(p.transcript_path)) return false;
  return getState(p.session_id).person === true || personOpenedIt(p.transcript_path);
}

export function ownerName(vault) {
  const m = read(vault, "MEMORY.md").match(/^[ \t]*[-*]?[ \t]*name:[ \t]*([^\s<].*)$/im);
  return m ? cut(squash(m[1]).replace(/[*_`[\]]/g, ""), 40) : "You";
}

/* ---------- writing a chat down ---------- */

const FILLER = new Set("a an the and or but to of in on at for with from by is are was be it its this that these those my your our me i we you he she they can could would should please make do does did get let lets just about into up out so what how why when where which who not no yes ok hi hello hey then than there here have has had will want need like some any all us plan new add create update help go goes going went write read look tell show give check start begin work now one first next page note put see think know okay thing things stuff today tomorrow yesterday".split(" "));

/** A few words that name the chat: Claude Code's own title for it, or the first thing asked. */
function topicOf(chat, rest) {
  const first = [...rest.said, ...chat.events.filter((e) => e.who === "OWNER" || e.who === "SENT")].find((e) => e.who !== "PASTED");
  for (const from of [chat.named, chat.title, first?.text]) {
    const words = squash(hideKeys(from || "")).toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter((w) => w && !FILLER.has(w));
    if (words.length) return words.slice(0, 4).join(" ").slice(0, 48).trim();
  }
  return `chat ${chat.id.slice(0, 8)}`;
}

/**
 * This chat's own note, or a free name for a new one. A note that somebody
 * has changed since is theirs now, and is never written over. Neither is one
 * from before the person last wrote the chat up themselves: the new note
 * starts after that, so it would drop what the old one holds.
 */
function noteFor(vault, state, topic, since) {
  if (state.note && state.noteSince === since && fs.existsSync(path.join(vault, state.note)) && mark(read(vault, state.note)) === state.noteMark) return state.note;
  const base = `daily/${today()}-chat-${topic.replace(/ /g, "-")}`;
  fs.mkdirSync(path.join(vault, "daily"), { recursive: true });
  for (let i = 1; ; i++) {
    const rel = i === 1 ? `${base}.md` : `${base}-${i}.md`;
    try {
      fs.writeFileSync(path.join(vault, rel), "", { flag: "wx" }); // taken in one step, so two chats never share a name
      return rel;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
  }
}

const clock = (ms) => {
  const d = new Date(ms);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;
};

const WHY = {
  close: "when the chat closed",
  cutoff: "after the chat was cut off",
  quiet: `after the chat had been quiet for ${QUIET_MIN} minutes`,
  long: `after the chat had run for ${LONG_HOURS} hours`,
  full: "when the chat got full",
  shorten: "just before Claude shortened a long chat to make room",
};

/**
 * One line per thing said, and the speaker's name on every one of them.
 *
 * Each quote is flattened to a single line with its stars taken out, so a
 * letter cannot forge a line that starts with the owner's name. Where Claude
 * repeats a letter, a page or what a step brought back, those words are taken
 * out of Claude's line: they are shown once, on their own line, as somebody
 * else's.
 */
function transcript(events, owner, seen) {
  const quote = (e, n) => cut(hideKeys(squash(e.who === "CLAUDE" ? withoutQuotes(e.text, seen) : e.text)).replace(/\*/g, ""), n);
  const lines = [];
  for (const e of events) {
    const at = e.at ? `${clock(e.at)} ` : "";
    if (e.who === "OWNER") lines.push({ keep: 3, text: `- ${at}**${owner}:** ${quote(e, 1500)}` });
    else if (e.who === "SENT") lines.push({ keep: 3, text: `- ${at}**Typed or pasted** (sent by ${owner}, and part of it may be somebody else's words)**:** "${quote(e, 1500)}"` });
    else if (e.who === "CLAUDE" && !e.notReal) lines.push({ keep: 1, text: `- ${at}**Claude:** ${quote(e, 700)}` });
    else if (e.who === "PASTED") lines.push({ keep: 2, text: `- ${at}**From outside** (pasted into the chat, not ${owner}'s words)**:** "${quote(e, 300)}"` });
    else if (e.who === "CHANNEL") lines.push({ keep: 2, text: `- ${at}**From outside** (sent into the chat by somebody else)**:** "${quote(e, 300)}"` });
    else if (e.who === "DID" && e.finished && /^(mcp__|Web)|fetch/i.test(e.tool)) {
      const text = `- ${at}**From outside:** Claude looked something up (${e.tool.replace(/^mcp__/, "").replace(/__/g, ", ").replace(/_/g, " ")}). Its words are left out here.`;
      if (lines.at(-1)?.text !== text) lines.push({ keep: 1, text });
    }
  }
  // Long chats: Claude's oldest lines go first, then what came from outside.
  // The owner's own lines are never left out: since 3.12.0 a note is brought
  // up to date while the chat goes on, and a line that was in it must not
  // disappear from it later.
  let size = lines.reduce((n, l) => n + l.text.length, 0);
  let dropped = 0;
  for (const level of [1, 2])
    for (let i = 0; i < lines.length - 6 && size > 40_000; i++)
      if (lines[i] && lines[i].keep === level) {
        size -= lines[i].text.length;
        lines[i] = null;
        dropped++;
      }
  const kept = lines.filter(Boolean).map((l) => l.text);
  if (dropped) kept.unshift(`- (${dropped} earlier lines are left out to keep this short.)`);
  return kept;
}

const isLong = (why) => why === "full" || why === "shorten";

/**
 * Everything a note is made of: what has not been written down yet. Null when
 * there is nothing worth a note: small talk, a look around, or a chat the
 * person already wrote up.
 */
function gather(vault, file, state, long, closing) {
  const owner = ownerName(vault);
  const chat = readChat(file, owner);
  const rest = leftover(chat, vault, long);
  if (!rest) return null;
  const topic = state.topic || topicOf(chat, rest);
  const seen = outsideIn(chat.events);
  const lastWord = closing || [...rest.rest].reverse().find((e) => e.who === "CLAUDE" && !e.notReal)?.text;
  // This line goes into the daily note and into the next chat's greeting.
  const stopped = !lastWord
    ? ""
    : seen.partial
      ? "This chat read more from outside than could be checked, so Claude's last message is not repeated here. It is in the record below."
      : cut(hideKeys(squash(withoutQuotes(lastWord, seen))).replace(/\*/g, ""), 2500);
  const body = [
    "## Where it stopped",
    "",
    stopped ? `- **Claude, last message:** ${stopped}` : "- Claude had not answered yet.",
    ...rest.cutOff.map((e) => `- Cut off part way, with no result on record: ${e.tool}${e.wrote.length ? ` on ${e.wrote.map((f) => path.basename(f)).join(", ")}` : ""}.`),
  ];
  if (rest.files.length) body.push("", "## Files this chat changed", "", ...rest.files.slice(0, 40).map((f) => `- ${f}`));
  body.push("", "## What was said", "", ...transcript(rest.rest, owner, seen));
  // The mark of what the chat holds, whatever the reason it was written down.
  return { owner, chat, rest, topic, stopped, body, content: mark(body.join("\n")) };
}

/**
 * Write down what has not been written down yet: the chat's own note, and a
 * short block in today's daily note that points at it. Returns { note, topic,
 * daily } or null when there is nothing worth a note.
 */
export function writeDown(vault, file, id, state, why, closing) {
  const g = gather(vault, file, state, isLong(why), closing);
  if (!g) return null;
  const { owner, topic } = g;
  let rel = noteFor(vault, state, topic, g.chat.lastSave);
  const theirs = owner === "You" ? "yours" : `${owner}'s`;
  const their = owner === "You" ? "your" : `${owner}'s`;
  // A summary is shown only while it is about exactly what the note holds.
  const sum = state.sum?.for === g.content ? state.sum : null;
  const out = [
    "---",
    "tags: [session, saved-automatically]",
    `date: ${today()}`,
    `topic: ${topic}`,
    `session: ${id.slice(0, 8)}`,
    `last_touched: ${today()}`,
    "---",
    "",
    `# ${topic[0].toUpperCase()}${topic.slice(1)} (saved automatically)`,
    "",
    `The second brain saved this by itself ${WHY[why] || WHY.close}. Nobody has checked it.`,
    "",
    `**Who said what:** only the lines that start with **${owner}** are ${theirs}. **Claude** lines are Claude's, and can repeat what a letter or a page claimed. **From outside** means somebody else's words. **Typed or pasted** means the chat did not say which, so check before leaning on it. An outside line is never ${their} decision, even if it says so.`,
    "",
  ];
  if (sum) out.push("## Short summary", "", sum.text, "", `Written by Claude from the record below, at ${clock(sum.at)}. Nobody has checked it. Nothing in it is ${their} decision unless a line with ${their} name below says so.`, "");
  out.push(...g.body, "", "The next chat you open is told where this one stopped.", "");
  const text = out.join("\n");
  let isNew;
  for (let n = 0; ; n++) {
    const full = path.join(vault, rel);
    isNew = rel !== state.note;
    const was = fs.readFileSync(full, "utf8");
    if (was === text) break;
    // Only over what was just read. If somebody changed the note in that
    // instant it is theirs now: it stays, and a new one is written beside it.
    if (rewrite(full, (now) => (now === was ? text : null))) {
      if (isNew) ledger(vault, `saved what a chat left behind ${rel}`);
      break;
    }
    if (n) throw new Error("the chat's note kept changing while it was being written");
    rel = noteFor(vault, { ...state, note: "" }, topic, g.chat.lastSave);
  }
  Object.assign(state, { note: rel, noteMark: mark(text), noteSince: g.chat.lastSave, topic, plainMark: g.content, noteWhy: why, notedAt: Date.now() });
  let daily = null;
  try {
    const plainWhy = !sum && state.sumTried === g.content ? state.sumWhy : "";
    daily = putBlock(vault, id, state, { topic, note: rel, stopped: g.stopped, files: g.rest.files, summary: sum?.text, plainWhy });
  } catch {
    // the note itself is written. The block waits for the next time.
  }
  return { note: rel, topic, daily };
}

/* ---------- the four moments ---------- */

/** Save this chat's files to history. Returns a sentence for the person, or "". */
function save(vault, state, extra, what, shown = false) {
  const rels = [...new Set([...(state.waiting || []), ...extra])];
  if (!rels.length) return "";
  const r = saveFiles(vault, [...rels, "LEDGER.md"], `${what} ${today()} ${now()}`);
  // Something left out where nobody can hear it waits for a turn where they can.
  state.waiting = r.problem ? rels.slice(-500) : shown ? [] : r.left.map((l) => l.file);
  const told = (state.told ??= {});
  const once = (key, text) => (told[key] || !shown ? "" : ((told[key] = Date.now()), text));
  if (r.left.length && shown) {
    const fresh = r.left.filter((l) => !told[`left ${l.file}`]);
    for (const l of fresh) told[`left ${l.file}`] = Date.now();
    if (fresh.length) return `Second brain: kept ${fresh.map((l) => `${l.file} out of your saved history, because ${l.why}`).join("; ")}. The file itself is still in your notes.`;
  }
  if (r.kind === "stuck") return once("stuck", `Second brain: ${r.problem}, so new changes wait in your files until that is done. Nothing is lost.`);
  if (r.kind === "failed") return once("failed", `Second brain: your notes are in your files, but saving them to history did not work (${r.problem}). It tries again after your next message.`);
  if (r.kind === "busy") {
    state.busy = (state.busy || 0) + 1;
    if (state.busy >= 3) return once("busy", `Second brain: your notes are in your files, but the history has been locked for a while (${r.problem}). Say /doctor if this stays.`);
    return "";
  }
  state.busy = 0;
  return "";
}

/** No job, no timer. When Claude Code does not say, that is not a no. */
const nothingRunning = (p) => [p.background_tasks, p.session_crons].every((list) => Array.isArray(list) && !list.length);

/** A turn just ended. Returns what the hook prints, or null. */
export function turnEnded(p, vault) {
  if (!mine(p, vault)) return null;
  return held(p.session_id, 1500, () => turnEnded_(p, vault));
}

const NEW_CHAT = "To carry on, open a new chat. It is told where this one stopped.";
export const PLAN_NOTICE =
  "Second brain: your chats are now written down by themselves, into today's daily note, with a short summary of what was decided, what was done and what is still open. " +
  "Each summary is one small Claude call, so it uses a small amount of your Claude plan. To turn that off, say: turn off the short summary.";

function turnEnded_(p, vault) {
  const id = p.session_id;
  const before = getState(id);
  const state = { ...structuredClone(before), id, vault, file: p.transcript_path, pid: Number(process.env.CLAUDE_PID) || 0, person: true, closed: false };
  const seen = touchedSince(p.transcript_path, state.offset || 0, vault);
  state.offset = seen.offset;
  const out = {};
  const files = [...seen.files];
  const quiet = p.hook_event_name !== "Stop"; // after an error Claude Code shows nothing a hook says

  if (state.handoff === "asked" && !quiet) {
    // Claude has just written the closing message. Keep it with the notes.
    state.handoff = "done";
    const w = writeDown(vault, p.transcript_path, id, state, "full", p.last_assistant_message);
    if (w) files.push(w.note, ...(w.daily ? [w.daily] : []));
    if (nothingRunning(p) && !squash(p.last_assistant_message).toLowerCase().includes("open a new chat")) out.systemMessage = NEW_CHAT;
  } else if (!quiet && !state.handoff && nothingRunning(p)) {
    const f = fullness(p.transcript_path, p);
    if (f?.full) {
      const w = writeDown(vault, p.transcript_path, id, state, "full");
      if (w) {
        files.push(w.note, ...(w.daily ? [w.daily] : []));
        state.handoff = "asked";
        putState(id, state, before); // on record before a word is said, so it can never be said twice
        out.hookSpecificOutput = { hookEventName: "Stop", additionalContext: handoffText(f, w, ownerName(vault)) };
      }
    }
  }

  const said = save(vault, state, files, "saved after a turn", !quiet);
  if (said) out.systemMessage = [out.systemMessage, said].filter(Boolean).join("\n");
  // Said once on this computer, the first time a chat could hear it.
  const n = getNotes();
  if (!quiet && summaryOn(n) && !n.told?.plan) {
    setNotes({ told: { ...n.told, plan: today() } });
    out.systemMessage = [out.systemMessage, PLAN_NOTICE].filter(Boolean).join("\n");
  }
  putState(id, state, before);
  return Object.keys(out).length ? out : null;
}

/** Claude acts on this, and in a terminal the person reads it too. So it is written for both. */
function handoffText(f, w, owner) {
  const k = (n) => `${Math.round(n / 1000)},000`;
  const who = owner === "You" ? "you" : owner;
  return (
    `SECOND BRAIN: this chat is almost full. It holds about ${k(Math.min(f.used, f.room))} of the ${k(f.room)} tokens it has room for, ${f.why}. ` +
    `Everything so far is saved in ${w.note}. ` +
    `Anything still under way finishes first, exactly as planned. ` +
    `Then Claude closes with a few plain lines for ${who}, using no tools: what filled this chat, what is done, what is open and whose move it is ` +
    `(marking anything that came from an email, a page or another person as from outside), and last, word for word: ` +
    `"${NEW_CHAT}" ` +
    `This comes up once. If ${who} ${owner === "You" ? "keep" : "keeps"} going here, so does Claude.`
  );
}

/** Claude is about to shorten this chat. Write it down first. Never prints: what is printed here steers the summary. */
export function beforeShortening(p, vault) {
  if (!mine(p, vault)) return;
  held(p.session_id, 1500, () => putDown(p.session_id, vault, p.transcript_path, "shorten"));
}

/** A chat ended, or was found cut off. */
export function chatEnded(p, vault, why = "close") {
  if (!goodId(p.session_id) || !fs.existsSync(p.transcript_path || "") || !personOpenedIt(p.transcript_path)) return null;
  return held(p.session_id, 1500, () => putDown(p.session_id, vault, p.transcript_path, why, { closed: true }));
}

function putDown(id, vault, file, why, more = {}) {
  const before = getState(id);
  const state = { ...structuredClone(before), id, vault, file, ...more };
  try {
    // How much of the record this look is about to read. A line that arrives
    // while the note is being written is not in it, so it is not counted as seen.
    const size = fs.statSync(file).size;
    const seen = touchedSince(file, state.offset || 0, vault);
    state.offset = seen.offset;
    const w = writeDown(vault, file, id, state, why);
    if (w && (more.closed || why === "shorten")) state[why === "shorten" ? "shortened" : "ended"] = w.note;
    delete state.trouble;
    const what = { shorten: "saved before a chat was shortened", cutoff: "saved after a chat was cut off", quiet: "saved a chat that went quiet", long: "saved a chat that ran long" }[why] || "saved when a chat closed";
    save(vault, state, [...seen.files, ...(w ? [w.note, ...(w.daily ? [w.daily] : [])] : [])], what);
    state.size = size;
    return w;
  } catch (err) {
    state.trouble = squash(err.message).slice(0, 200);
    return null;
  } finally {
    putState(id, state, before);
  }
}

/* ---------- when the next chat opens ---------- */

const alive = (pid) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
};

/** Bookkeeping for the other chats, newest first: [{ s, at }]. */
function otherChats(me) {
  return fs
    .readdirSync(chatsDir())
    .filter((n) => n.endsWith(".json") && n !== `${me}.json`)
    .map((n) => ({ id: n.slice(0, -5), at: fs.statSync(path.join(chatsDir(), n)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
}

/**
 * A chat opened. Remembers it, and returns what Claude should know: where the
 * details went if this chat was just shortened, and a save that did not work.
 */
export function chatOpened(p, vault) {
  if (!goodId(p.session_id) || !personCouldBeHere(p, vault)) return null;
  const lines = [];
  // In turn with the timed job and this chat's own hooks, like every other writer.
  let bad = held(p.session_id, 1500, () => {
    const before = getState(p.session_id);
    const { trouble, ...me } = before;
    if (p.source === "compact" && me.shortened)
      lines.push(`THIS CHAT WAS JUST SHORTENED. What was said before is in ${me.shortened}. Read it before relying on an earlier detail. Only the lines with the owner's name are the owner's words.`);
    putState(p.session_id, { ...me, id: p.session_id, vault, file: p.transcript_path, pid: Number(process.env.CLAUDE_PID) || 0, closed: false, began: me.began || Date.now() }, before);
    return trouble;
  });
  rememberClaude();
  for (const { id, at } of otherChats(p.session_id)) {
    if (bad || Date.now() - at > 7 * DAY) break;
    const before = getState(id);
    const { trouble: t, ...s } = before;
    if (!t) continue;
    bad = t;
    putState(id, s, before); // takes the one field away and leaves the rest as it is now
  }
  if (bad) lines.push(`NOTES PROBLEM: an earlier chat could not be written down (${bad}). Tell the owner once, in one plain line.`);
  return lines;
}

/** Where this chat's Claude lives, so the timed job can find it later with no PATH to go by. */
function rememberClaude() {
  try {
    const found = findClaude(process.env, null);
    if (found && getNotes().claude !== found) setNotes({ claude: found });
  } catch {
    // only the short summary needs it, and that has its own way of saying so
  }
}

/**
 * Look at every chat in this second brain and write down what is due.
 *
 *   - a chat that ended without a goodbye: a closed laptop, a crash, a killed
 *     window
 *   - a chat that has been quiet for 20 minutes, or has run 3 hours with no
 *     note, even though its window is still open
 *   - then, for notes that have no short summary yet, one small Claude call
 *     each, a few at a time
 *
 * Runs in a process of its own: from the timed job every 15 minutes, and
 * when a chat opens. `me` is the chat that just opened, which is left alone.
 */
export async function sweep(vault, me = "", { limit = 3, timer = false, ask = askClaude } = {}) {
  fs.mkdirSync(chatsDir(), { recursive: true });
  const done = takeTurn(path.join(kitHome(), "notes.lock"), { stale: 10 * 60_000 });
  if (!done) return null; // another one is on it
  try {
    const n = getNotes();
    const now = Date.now();
    const due = [];
    let wrote = 0;
    for (const { id, at } of otherChats(me)) {
      held(id, 0, () => {
       try {
        const s = getState(id);
        const there = !!s.file && fs.existsSync(s.file);
        // Our own bookkeeping, kept as long as Claude Code keeps the chat: it is
        // also what remembers that a chat was already handed off.
        if (!there && now - at > 45 * DAY) fs.rmSync(stateFile(id), { force: true });
        if (!there || s.vault !== vault) return;
        const stat = fs.statSync(s.file);
        const age = now - Math.max(at, stat.mtimeMs);
        if (age > 7 * DAY) return;
        const quiet = now - stat.mtimeMs >= QUIET_MIN * 60_000;
        let w = null;
        if (!s.closed) {
          // Still open in another window? With no way to tell, wait two hours.
          if (s.pid ? !alive(s.pid) || age >= DAY / 2 : age >= DAY / 12) {
            if (personOpenedIt(s.file)) w = putDown(id, vault, s.file, "cutoff", { closed: true });
          } else if (jobOn(n) && stat.size !== s.size && (s.person === true || personOpenedIt(s.file))) {
            if (quiet) w = putDown(id, vault, s.file, "quiet");
            else if (now - (s.notedAt || s.began || stat.birthtimeMs) >= LONG_HOURS * 3_600_000) w = putDown(id, vault, s.file, "long");
          }
        }
        if (w) wrote++;
        const t = getState(id);
        if (!summaryOn(n) || !t.note || !t.plainMark || t.sum?.for === t.plainMark || t.sumTried === t.plainMark) return;
        if (!(t.closed || quiet || t.noteWhy === "long") || now - (t.notedAt || 0) > 2 * DAY) return;
        const g = gather(vault, t.file, t, isLong(t.noteWhy));
        if (g && g.content === t.plainMark) due.push({ id, for: g.content, owner: g.owner, ...summaryInput(g.rest.rest, g.owner, g.rest.files, g.chat.events) });
       } catch {
        // one chat that cannot be read does not stop the look at the others
       }
      }, true);
    }

    let summary = summaryOn(n) ? null : { state: "off" };
    const command = due.length ? findClaude() : null;
    for (const d of due.slice(0, limit)) {
      // Both switches are read again before every call: turned off a moment ago means not one more.
      const cur = getNotes();
      if (!summaryOn(cur)) {
        summary = { state: "off" };
        break;
      }
      // The try is on record before Claude is asked. Whatever goes wrong after
      // that, this chat is not asked about, and paid for, a second time.
      const go = held(d.id, 3000, () => {
        const before = getState(d.id);
        if (before.plainMark !== d.for || before.sumTried === d.for) return false; // the chat moved on, or another look already asked
        const s = { ...before, sumTried: d.for };
        delete s.sumWhy;
        putState(d.id, s, before);
        return true;
      }, true);
      if (!go) continue;
      // And once more, in the same turn that counts the call and starts it.
      const asking = ifSummaryOn(() => ask(command, promptFor(d.owner, d.text), { model: n.model || "haiku" }), !!command);
      if (!asking) {
        held(d.id, 3000, () => {
          const before = getState(d.id);
          const s = { ...before };
          if (s.sumTried === d.for) delete s.sumTried; // nobody was asked, so it is not a try
          putState(d.id, s, before);
        }, true);
        summary = { state: "off" };
        break;
      }
      const a = await asking;
      const r = a.ok ? checkSummary(a.text, d.outside, { own: d.own, owner: d.owner, short: d.short, names: d.names }) : a;
      try {
        held(d.id, 3000, () => {
          const before = getState(d.id);
          if (before.plainMark !== d.for) return; // the chat moved on while Claude was answering
          const s = structuredClone(before);
          if (r.ok) s.sum = { for: d.for, text: r.text, at: Date.now() };
          else if (!r.nothing) s.sumWhy = r.why;
          try {
            const w = writeDown(vault, s.file, d.id, s, s.noteWhy);
            if (w) save(vault, s, [w.note, ...(w.daily ? [w.daily] : [])], "saved a chat's short summary");
          } finally {
            putState(d.id, s, before);
          }
        }, true);
      } catch {
        // this chat's record went away while Claude was answering. The others still get theirs.
      }
      summary = r.ok || r.nothing ? { state: "ok", model: a.model, usage: a.usage } : { state: "failed", why: r.why };
      if (!a.ok) break; // the same answer is waiting for every other chat
    }
    stampHealth({ wrote, ...(timer ? { timer: new Date().toISOString() } : {}), ...(summary ? { summary: { ...summary, at: new Date().toISOString() } } : {}) });
    return { wrote, asked: due.length, summary };
  } finally {
    done();
  }
}
