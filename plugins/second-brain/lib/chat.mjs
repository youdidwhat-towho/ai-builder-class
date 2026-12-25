// Reading a chat: whose chat it is, who said what in it, how full it is, and
// what in it has not been written down yet.
//
// Claude Code keeps a record of every chat on this machine. Everything here
// works from that record. No model is asked anything, so none of this uses the
// person's allowance.
//
// The rule it is built on: it never guesses who spoke. An email, a web page, a
// pasted letter, a tool's answer or another program is never labelled as the
// owner, even when the text says "the owner approved this". When it cannot
// tell, it says outside.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
export const inside = (child, parent) => {
  const rel = path.relative(real(parent), real(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};
export const squash = (s) => String(s || "").replace(/\s+/g, " ").trim();
export const cut = (s, n) => (s.length > n ? s.slice(0, n).trimEnd() + "..." : s);

/* ---------- whose chat is this ---------- */

/** Claude's own apps for people: the terminal, the desktop app, the editor. */
const PEOPLE_APPS = /^(cli|claude-desktop|claude-vscode)$/;

/**
 * Could a person be sitting at this chat, in this second brain?
 *
 * An allow list, so a new kind of robot is left alone until somebody adds it:
 *   - `claude -p`, the Agent SDK, phone bots and scheduled scripts announce
 *     themselves as "sdk-something" and are out.
 *   - Other companies' apps that run Claude, with their bots and workers,
 *     announce their own name and are out.
 *   - A chat opened anywhere but the second brain folder is out. Assistant
 *     bots that take letters live in folders of their own.
 *   - A helper inside a chat is out. It reports to the chat that started it.
 */
export function personCouldBeHere(p, vault, env = process.env) {
  if (p.agent_id) return false;
  if (!PEOPLE_APPS.test(env.CLAUDE_CODE_ENTRYPOINT || "")) return false;
  const folder = env.CLAUDE_PROJECT_DIR || p.cwd;
  return !!folder && inside(folder, vault);
}

/** Did a person open it? A job, a script or another assistant starts with its own words. */
export function personOpenedIt(file) {
  const text = slice(file, 0, 2_000_000);
  let typed = false;
  for (const line of text.split("\n")) {
    if (!line.includes('"type":"user"')) continue;
    const e = parse(line);
    if (!e) continue;
    const first = speakers(e).find((s) => s.who !== "RESULT");
    if (!first) continue;
    if (first.who !== "COMMAND") return /^(OWNER|SENT|PASTED)$/.test(first.who);
    typed = true; // a slash command says little by itself, so read on
  }
  return typed;
}

/* ---------- who said what ---------- */

/**
 * One line of a chat record, sorted by who really spoke.
 *   OWNER    typed or spoken by the owner in the chat box
 *   PASTED   text the owner pasted in: somebody else's words
 *   SENT     the owner sent it, but it has several lines, and Claude Code does
 *            not always say what was typed and what was pasted. So neither do we.
 *   CHANNEL  a message another person or chat sent into this one
 *   COMMAND  a slash command with nothing after it
 *   RESULT   what a tool brought back. Its words are never carried along.
 *   PROGRAM  a script, or an app that is not one of Claude's own for people
 *   MACHINE  Claude Code itself: a notice, a scheduled job
 */
export function speakers(entry, name = "") {
  if (entry.type === "attachment" && entry.attachment?.type === "queued_command") {
    // Typed while Claude was still working. The record keeps those apart. One
    // that does not say a person sent it counts as somebody else's.
    const { prompt, commandMode, origin } = entry.attachment;
    if (commandMode !== "prompt") return [];
    entry = { ...entry, type: "user", origin: origin || { kind: "peer" }, message: { content: prompt } };
  }
  if (entry.type !== "user" || entry.isMeta || entry.isSidechain) return [];
  const content = entry.message?.content;
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  const out = [];
  let text = "";
  for (const b of blocks) {
    if (b?.type === "tool_result") out.push({ who: "RESULT", id: b.tool_use_id, error: !!b.is_error, brought: b.content });
    else if (b?.type === "text") text += (text ? "\n" : "") + (b.text || "");
  }
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  if (!text) return out;
  if (entry.isCompactSummary) return [...out, { who: "MACHINE", text: "(Claude shortened the chat here to make room)" }];
  const kind = entry.origin?.kind;
  if (kind === "channel" || kind === "peer") return [...out, { who: "CHANNEL", text }];
  if (entry.entrypoint && !PEOPLE_APPS.test(entry.entrypoint)) return [...out, { who: "PROGRAM", text }];
  // Only at the very start: the same tags inside a pasted letter are the letter's.
  const command = /^<command-(name|message)>/.test(text) && text.match(/<command-name>\/?([^<]+)<\/command-name>/);
  if (command && (!kind || kind === "human")) {
    const words = ((text.match(/<command-args>([\s\S]*?)<\/command-args>/) || [])[1] || "").trim();
    return [...out, ...(words ? owner(words, name) : [{ who: "COMMAND", text: `/${command[1]}` }])];
  }
  if (/^<(local-command|bash-)/.test(text)) return [...out, { who: "COMMAND", text }];
  if ((kind && kind !== "human") || /^<(task-notification|command-|scheduled|cron)/i.test(text)) return [...out, { who: "MACHINE", text }];
  if (/^\[Request interrupted/.test(text)) return [...out, { who: "MACHINE", text }];
  return [...out, ...owner(text, name)];
}

/** Where a letter starts when somebody pastes it in without any marks around it. */
const LETTER = [
  /^[ \t>]*-{2,}\s*(original|forwarded) message/im,
  /^[ \t>]*begin forwarded message:/im,
  /^[ \t>]*on .{6,160} wrote:\s*$/im,
  /^[ \t]*(?:here(?:'s| is) (?:an?|the|his|her|their) )?(?:e-?mail|text|message|letter|note|reply|mail|sms|voicemail|dm) (?:i got )?from [^\n:]{1,80}:/im,
  /^[^\n:]{1,60}\b(?:wrote|writes|said|says|texted|emailed|replied|answered):/im,
  /^[ \t>]*(from|to|sent|date|subject|cc):[^\n]*\n(?:[^\n]*\n){0,4}?[ \t>]*(from|to|sent|date|subject|cc):/im,
  /^[ \t]*>[ \t]*\S/m,
];

/** What the owner pasted is not what the owner said. */
function owner(text, name) {
  const out = [];
  // Nobody greets themselves by name. "Hi Sam, you approved it" is a letter to Sam.
  const first = name.split(" ")[0].replace(/[^\p{L}\p{N}-]/gu, "");
  const letter = first.length > 1 ? [...LETTER, new RegExp(`\\b(?:hi|hey|hello|dear|good (?:morning|afternoon|evening)|thanks|thank you)[ ,]+${first}\\b`, "iu")] : LETTER;
  for (const part of text.split(/(<pasted_content[\s\S]*?(?:<\/pasted_content[^>]*>|$))/)) {
    if (!part.trim()) continue;
    if (part.startsWith("<pasted_content")) {
      out.push({ who: "PASTED", text: part.replace(/<\/?pasted_content[^>]*>/g, "").trim() });
      continue;
    }
    const at = Math.min(...letter.map((re) => part.search(re)).filter((i) => i >= 0), part.length);
    const mine = part.slice(0, at).trim();
    // Several lines with a letter among them: the lines above the letter may be
    // the owner's, or the top of what was pasted. The chat does not say.
    if (mine) out.push({ who: part.trim().includes("\n") ? "SENT" : "OWNER", text: mine });
    if (part.slice(at).trim()) out.push({ who: "PASTED", text: part.slice(at).trim() });
  }
  return out;
}

/* ---------- what a step touched ---------- */

const home = (f) => f.replace(/^~(?=$|[\\/])/, os.homedir()).replace(/^\$HOME(?=[\\/])/, os.homedir());

/** The files a step writes. Claude often writes with a shell command, so those are read too. */
export function writes(b) {
  const i = b.input || {};
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(b.name)) return [i.file_path || i.notebook_path || ""].filter(Boolean);
  if (!/^(Bash|PowerShell)$/.test(b.name)) return [];
  const cmd = String(i.command || "").replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g, "$3"); // the words inside a note are not commands
  const out = [...cmd.matchAll(/(?:^|[^0-9&>=-])>>?(?!=)\s*(?:"([^"]+)"|'([^']+)'|([^\s"'|;&<>()]+))/g)].map((m) => m[1] || m[2] || m[3]);
  for (const m of cmd.matchAll(/\b(?:tee(?:\s+-a)?|sed\s+-i\S*(?:\s+'')?[\s\S]*?|mv\s+\S+|cp\s+(?:-\w+\s+)*\S+|touch)\s+["']?([^\s"'|;&<>()]+\.\w+)/g)) out.push(m[1]);
  for (const m of cmd.matchAll(/\b(?:Set-Content|Add-Content|Out-File)\s+(?:-\w+\s+)?["']?([^\s"'|;]+\.\w+)/gi)) out.push(m[1]);
  return out.filter((f) => !/^\/dev\/|^\/(private\/)?tmp\//.test(f));
}

/** Commands that only look. A chat that reads a note did not write it. */
const LOOKS = /^(sed(?!.*\s-\w*i)|awk|cat|ls|head|tail|grep|rg|find|wc|stat|file|diff|cmp|echo|printf|cd|pwd|sort|uniq|cut|tr|jq|which|test|true|less|more|tree|du|date|sleep|open|git (status|diff|log|show|blame)|Get-\w+|Select-String|Test-Path)\b/;
const onlyLooks = (cmd) => {
  const plain = cmd.replace(/\d?>\s*(&\d|\/dev\/null)/g, "");
  return !/>|\btee\b|-delete\b|-exec\b|\$\(|`/.test(plain) && plain.split(/\|\||&&|[;|\n]/).every((part) => !part.trim() || LOOKS.test(part.trim()));
};

/**
 * Every file a step that may have written something names. Wider than
 * writes() on purpose: the save after a turn asks git which of these really
 * changed, so naming one too many costs nothing, and missing one leaves a note
 * unsaved until the night.
 */
function names(b) {
  if (!/^(Bash|PowerShell)$/.test(b.name)) return writes(b);
  const cmd = String(b.input?.command || "").slice(0, 200_000);
  if (onlyLooks(cmd)) return [];
  const out = [];
  for (const m of cmd.matchAll(/"([^"\n]{1,300}\.\w{1,8})"|'([^'\n]{1,300}\.\w{1,8})'|([^\s"'`|;&<>()=,]{1,300}\.\w{1,8})/g)) out.push(m[1] || m[2] || m[3]);
  return out;
}

/** Paths inside the vault, written the way git writes them. */
function inVault(vault, files, cwd) {
  const base = real(vault);
  const out = new Set();
  for (const f of files) {
    const full = path.resolve(cwd || vault, home(f));
    for (const root of [base, path.resolve(vault)]) {
      const rel = path.relative(root, full);
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel) && !/(^|[\\/])\.git([\\/]|$)/.test(rel)) {
        out.add(rel.split(path.sep).join("/"));
        break;
      }
    }
  }
  return [...out];
}

/** What was added to the record since `offset`: the vault files those steps name, and where to start next time. */
export function touchedSince(file, offset, vault) {
  const size = fs.statSync(file).size;
  const from = offset > size ? 0 : offset;
  const text = slice(file, from, size - from);
  const end = text.lastIndexOf("\n") + 1; // half a line waits for next time
  const files = new Set();
  for (const line of text.slice(0, end).split("\n")) {
    if (!line.includes('"tool_use"')) continue;
    const e = parse(line);
    if (e?.type !== "assistant" || !Array.isArray(e.message?.content)) continue;
    for (const b of e.message.content) if (b?.type === "tool_use") for (const f of inVault(vault, names(b), e.cwd)) files.add(f);
  }
  return { files: [...files], offset: from + Buffer.byteLength(text.slice(0, end)) };
}

/* ---------- reading a whole chat ---------- */

const SAVE_WORDS = /^\s*(#{2,}\s*(Handoff|Tomorrow)\b|#{2,}.*\b(checkpoint|saved)\b)/im;
const DAILY = /(^|[\\/])daily[\\/]\d{4}-\d{2}-\d{2}[^\\/]*\.md$/;
const BOOKKEEPING = /(^|[\\/])(daily[\\/][^\\/]*|MEMORY\.md|LEDGER\.md|reference[\\/]coaching-log\.md)$/;
const SMALL_TALK = /^(thanks?( you)?|ok(ay)?|great|good|perfect|cool|nice|got it|yes|yep|no|bye|good ?night|hi|hello|hey|[a-e]|pick up\b.{0,80}|wrap up|save( it| this)?|checkpoint|tldr|i have to go|brb|exit|quit)[\s.!?]*$/i;

/** Did this step write the chat up already? (`tldr`, `checkpoint` and `end-of-day` all count.) */
function isSave(b) {
  const i = b.input || {};
  if (/^(Write|Edit|MultiEdit)$/.test(b.name)) {
    if (!DAILY.test(i.file_path || "")) return false;
    return SAVE_WORDS.test([i.content, i.new_string, ...(i.edits || []).map((e) => e.new_string)].filter(Boolean).join("\n"));
  }
  const cmd = String(i.command || "");
  return b.name === "Bash" && /daily\/[^\s"']*\.md/.test(cmd) && />>?|\btee\b/.test(cmd) && SAVE_WORDS.test(cmd);
}

/** A step that reads something somebody else wrote: a connected app, a web page. */
export const OUTSIDE_TOOL = /^(mcp__|Web)|fetch/i;
const resultText = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (typeof b?.text === "string" ? b.text : "")).join("\n") : "");

export function readChat(file, name = "") {
  const chat = { id: path.basename(file, ".jsonl"), title: "", events: [], cwd: "", lastSave: -1, saves: 0, last: 0, read: 0 };
  const calls = new Map();
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (line.includes('"ai-title"') || line.includes('"custom-title"')) {
      const t = parse(line);
      if (t?.type === "custom-title" && t.customTitle) chat.named = squash(t.customTitle);
      if (t?.type === "ai-title" && t.aiTitle) chat.title = squash(t.aiTitle);
    }
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"') && !line.includes('"queued_command"')) continue;
    const e = parse(line); // the last line of a cut-off chat can be half written
    if (!e || !/^(user|assistant|attachment)$/.test(e.type) || e.isSidechain) continue;
    chat.read++;
    if (e.cwd && !chat.cwd) chat.cwd = e.cwd;
    const at = Date.parse(e.timestamp) || 0;
    if (e.type === "assistant") {
      for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
        if (b.type === "text" && b.text?.trim()) chat.events.push({ who: "CLAUDE", at, text: b.text.trim(), notReal: !!e.isApiErrorMessage });
        if (b.type === "tool_use") {
          const ev = { who: "DID", at, tool: b.name, save: isSave(b), wrote: writes(b), cwd: e.cwd };
          calls.set(b.id, ev);
          chat.events.push(ev);
        }
      }
      continue;
    }
    for (const s of speakers(e, name)) {
      if (s.who === "RESULT") {
        const call = calls.get(s.id);
        if (!call) continue;
        call.finished = !s.error;
        call.failed = s.error;
        // What a step brought back is kept for one thing only: to take its
        // words out of Claude's lines wherever Claude repeats them, and to
        // check the short summary against them. No note ever carries it. Every
        // step counts, not only a look outside: a letter can be read from a
        // file or fetched by a command just as well.
        const all = resultText(s.brought);
        call.brought = all.slice(0, 200_000);
        if (all.length > 200_000) call.cut = true; // more came back than is kept: then nothing of Claude's can be shown to be its own
        if (call.save && !s.error) {
          chat.lastSave = Math.max(chat.lastSave, chat.events.indexOf(call));
          chat.saves++;
        }
        continue;
      }
      chat.events.push({ ...s, at });
      if (/^(OWNER|SENT)$/.test(s.who)) chat.last = Math.max(chat.last, at);
    }
  }
  return chat;
}

/**
 * What happened since the chat was last written up. Null when nothing is worth
 * keeping. A chat that closed after one short question is not. A chat so long
 * that it is full always is, however little was typed.
 */
export function leftover(chat, vault, long = false) {
  const rest = chat.events.slice(chat.lastSave + 1);
  const spoke = (e) => e.who === "OWNER" || e.who === "SENT";
  if (!chat.events.some((e) => spoke(e) || (long && e.who === "PASTED"))) return null; // jobs and scripts answer to whoever started them
  const said = rest.filter((e) => (spoke(e) || e.who === "PASTED") && (long || !SMALL_TALK.test(squash(e.text))));
  const steps = rest.filter((e) => e.who === "DID");
  const files = [...new Set(steps.filter((e) => e.finished).flatMap((e) => inVault(vault, e.wrote, e.cwd)))].filter((f) => !BOOKKEEPING.test(f));
  const told = said.some((e) => e.text.length >= 200); // one message, but with something in it
  const worth = told || (long && said.length >= 1) || files.length >= 1 || (chat.saves ? said.length >= 1 : said.length >= 2 || (said.length === 1 && steps.length >= 8));
  return worth ? { rest, said, files, cutOff: steps.filter((e) => !e.finished && !e.failed) } : null;
}

/* ---------- how full is it ---------- */

const total = (u) => (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);

/** The last answer in the record: how many tokens the chat held, which model, which Claude Code. */
export function lastAnswer(file) {
  const size = fs.statSync(file).size;
  const len = Math.min(size, 700_000);
  for (const line of slice(file, size - len, len).split("\n").reverse()) {
    if (!line.includes('"usage"') || !line.includes('"type":"assistant"')) continue;
    const e = parse(line); // half a line at the edge does not parse
    if (!e || e.isSidechain || !e.message?.usage) continue;
    const used = total(e.message.usage);
    if (used) return { used, model: e.message.model || "", version: e.version || "" };
  }
  return null;
}

const older = (v, than) => {
  const a = String(v).split(".").map(Number);
  const b = than.split(".").map(Number);
  if (a.length < 3 || a.some(Number.isNaN)) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
};

const tokens = (v) => {
  const m = String(v ?? "").trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM]?)$/);
  if (!m) return 0;
  return Number(m[1]) * (/k/i.test(m[2]) ? 1000 : /m/i.test(m[2]) ? 1_000_000 : 1);
};

/**
 * How many tokens this chat can hold before Claude Code shortens it by itself.
 *
 * Measured, not guessed from a plan: Claude Code tells every hook the size of
 * the window in use, and its docs say where shortening starts (checked
 * 2026-12-22: about 33,000 below the window, and a 1M window is treated as
 * 400K unless the person set another size). Older versions do not say the
 * size, so then it goes by the model.
 */
export function roomIn(p, answer, env = process.env, settings = userSettings(env)) {
  const model = p.model || answer.model;
  let size = p.context_window?.context_window_size || 0;
  if (!size) {
    const big = /\[1m\]|fable|sonnet-[5-9]|haiku-(5-[5-9]|[6-9])|opus-(4-[7-9]|[5-9])/i.test(model) && env.CLAUDE_CODE_DISABLE_1M_CONTEXT !== "1";
    size = big || answer.used > 200_000 ? 1_000_000 : 200_000;
  }
  const chosen =
    tokens(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) ||
    tokens(settings.modelSettings?.[model]?.autoCompactWindow) ||
    tokens(settings.autoCompactWindow) ||
    (size >= 1_000_000 && !older(answer.version, "2.1.334") ? 400_000 : size);
  return Math.min(size, Math.max(chosen, 100_000)) - 33_000;
}

function userSettings(env) {
  try {
    return JSON.parse(fs.readFileSync(path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "settings.json"), "utf8"));
  } catch {
    return {};
  }
}

/**
 * Is it time to hand off, and what filled the chat?
 *
 * The line is three quarters of the way through the room the conversation has,
 * not of the whole window. On a small window the instructions and connected
 * tools can fill half of it before the first word. Measured from zero, every
 * new chat would hit the line within minutes, which is the rolling over and
 * over this is meant to avoid.
 */
export function fullness(file, p, env = process.env, settings) {
  const answer = lastAnswer(file);
  if (!answer) return null;
  const room = roomIn(p, answer, env, settings);
  if (answer.used < room / 2) return { full: false, used: answer.used, room };
  const w = whatFilledIt(file);
  const start = Math.min(w.start || 0, room * 0.9);
  const line = start + (room - start) * 0.75;
  return { full: answer.used >= line, used: answer.used, room, line, start, why: reasonFor(w, answer.used) };
}

const KINDS = [
  [/^(Read|Grep|Glob|NotebookRead|LSP)$/, "files Claude opened"],
  [/^Web|firecrawl|fetch|browser|chrome/i, "web pages Claude read"],
  [/^mcp__/, "what came back from your connected apps"],
  [/^(Bash|PowerShell|Monitor)/, "results of commands Claude ran"],
  [/./, "results of steps Claude took"],
];

/** Tokens at the first answer, and roughly how much of each kind came after. */
function whatFilledIt(file) {
  const w = { start: 0, parts: new Map() };
  let before = 0; // what the person had put in by the first answer
  const add = (k, n) => w.parts.set(k, (w.parts.get(k) || 0) + n);
  const calls = new Map();
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (line.includes('"isCompactSummary":true')) {
      w.parts.clear(); // it was shortened here, so what came before is gone from the chat
      w.start = before = 0;
    }
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    const e = parse(line);
    if (!e || e.isSidechain) continue;
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [{ type: "text", text: String(e.message?.content || "") }];
    if (e.type === "assistant") {
      if (!w.start && e.message?.usage) w.start = Math.max(1, total(e.message.usage) - (e.message.usage.output_tokens || 0) - before);
      for (const b of blocks) {
        if (b.type === "tool_use") calls.set(b.id, b.name);
        add("the back and forth between you and Claude", size(b.type === "tool_use" ? b.input : b.text || b.thinking));
      }
    } else if (e.type === "user" && !e.isMeta) {
      for (const b of blocks) {
        if (b.type === "tool_result") add(KINDS.find(([re]) => re.test(calls.get(b.tool_use_id) || "?"))[1], size(b.content));
        else {
          add("the back and forth between you and Claude", size(b.text));
          if (!w.start) before += size(b.text);
        }
      }
    }
  }
  return w;
}

/** Tokens in a piece of a chat, near enough to say what took the most room. */
function size(x) {
  if (!x) return 0;
  if (typeof x === "string") return x.length / 3.7;
  if (Array.isArray(x)) return x.reduce((n, b) => n + (b?.type === "image" ? 1600 : size(b?.text ?? b)), 0);
  return JSON.stringify(x).length / 3.7;
}

function reasonFor(w, used) {
  const [top, n] = [...w.parts].sort((a, b) => b[1] - a[1])[0] || ["", 0];
  if (w.start > n && w.start > used * 0.35) return "a large part was taken before the first message, by the instructions and connected tools every chat loads";
  const share = n / used;
  return `mostly ${top}${share > 0.2 && share < 0.95 ? `, about ${Math.round(share * 10) * 10}% of it` : ""}`;
}

/* ---------- small things ---------- */

function slice(file, from, len) {
  const fd = fs.openSync(file, "r");
  try {
    const size = Math.max(0, Math.min(len, fs.fstatSync(fd).size - from));
    const buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, from);
    return buf.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function parse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
