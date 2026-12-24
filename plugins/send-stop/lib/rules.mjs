// The send stop: what counts as sending, and what happens then.
//
// Nothing goes out to another person, gets posted, paid or deleted in an
// outside service until the owner clicks. Reads, drafts and notes go straight
// through. hooks/send-stop.mjs runs this before every shell command and every
// connected tool, in every chat, in every helper a chat starts.
//
// Three answers:
//   allow    nothing leaves. Say nothing.
//   ask      Claude shows the owner a card. "Always allow" does not skip it.
//   refuse   there is nobody who could answer a card here, so it does not go.
//
// Why "refuse" exists: with approvals switched off, some programs answer
// Claude's cards with yes by themselves (a phone bot does, and so does Orca in
// Full access and in Plan entered from it). An "ask" there is a yes.
//
// Not sure means stop. A tool with a name this file does not understand gets a
// card. The owner can settle it once in ~/.claude/send-stop.json:
//
//   {
//     "batches": "click",          one click when a batch script starts (default)
//                                  "allow": the scripts below start without one
//     "batchScripts": ["~/tools/send_list.py"],
//     "neverStop": ["mcp__Notes__my_pages"],
//     "alwaysStop": ["mcp__Thing__go"]
//   }

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SETTINGS = path.join(os.homedir(), ".claude", "send-stop.json");
const MAX_SCRIPT = 400_000; // characters read from a script before giving up on it
const MAX_DEPTH = 4; // scripts that start scripts that start scripts

const allow = { verdict: "allow" };
const stop = (what, extra = {}) => ({ verdict: "stop", what, ...extra });

/* ---------- the owner's settings ---------- */

const home = (p) => String(p || "").replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, os.homedir());

export function loadSettings(file = SETTINGS) {
  const strict = { batches: "click", batchScripts: [], neverStop: [], alwaysStop: [], problem: null };
  if (!fs.existsSync(file)) return strict;
  let own;
  try {
    own = JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch (err) {
    return { ...strict, problem: `${file} can't be read (${err.message}), so the strict settings are used` };
  }
  const list = (k) => (Array.isArray(own[k]) ? own[k].filter((x) => typeof x === "string") : []);
  return {
    batches: own.batches === "allow" ? "allow" : "click",
    batchScripts: list("batchScripts").map((p) => path.resolve(home(p))),
    neverStop: list("neverStop"),
    alwaysStop: list("alwaysStop"),
    problem: null,
  };
}

/* ---------- connected tools ---------- */

const words = (s) =>
  String(s)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
const set = (s) => new Set(s.trim().split(/\s+/));

const READ = set(`get list search read find fetch query describe view show look lookup check count preview inspect
  whoami export download analyze analyse explain compare suggest summarize resolve verify validate evaluate audit scan
  watch unwatch wait poll browse open status help guide discover detect measure calculate estimate map scrape crawl parse
  observe recheck refresh grep readme related prepare current next prev enrich decompile demangle recover correlate monitor goto
  extract screenshot snapshot capture navigate load ask retrieve select filter autocomplete ping debug trace
  tabs tail diagnostics is has can recommend match identify decode`);
const GOES_OUT = set(`send reply respond forward post publish broadcast blast invite dm sms email mail text dial phone
  notify share pay charge refund transfer purchase buy subscribe checkout payout sign tweet retweet comment delete
  remove trash destroy purge erase wipe empty submit book order void capture_payment unsubscribe bid donate withdraw
  message resend announce schedule cancel approve answer react unsend merge`);
const SAVES = set(`create add update set save write edit insert append upsert put patch log mark move rename upload
  import copy make generate start enable pick label unlabel archive unarchive star unstar tag untag assign unassign
  complete reopen apply modify new build store record link unlink pin unpin duplicate restore configure register
  attach sort arrange group replace change note file draw compose crop resize convert transcribe translate organize
  organise stop pause resume close finish annotate revise retry split fix relight outpaint angle turn sync`);
const RUNS = set(`execute run call invoke trigger perform exec proxy request dispatch do use batch`);
// Saving one of these reaches a person or moves money.
const REACHES = set(`message messages email emails mail sms dm dms post posts tweet tweets comment comments reply
  replies invite invites invitation invitations permission permissions share shares payment payments charge charges
  refund refunds transfer transfers payout payouts order orders subscription subscriptions checkout broadcast
  broadcasts campaign campaigns call calls story reel envelope envelopes signature invoice invoices bid giveaway
  announcement announcements notification notifications collaborator collaborators member members reaction reactions
  invitee invitees attendee attendees guest guests public sharing visibility access role roles webhook webhooks topup billing`);
// Verbs strong enough to mean it wherever they stand in a name.
const HARD = set("send publish forward reply broadcast pay charge refund delete invite");
// Joining somebody to one of these starts messages to them. So does switching one on.
const MACHINES = set("automation automations sequence sequences campaign campaigns workflow workflows cadence cadences plan plans drip form forms");
const JOINS = set("add enroll assign start enable resume activate subscribe");
// Names that say one thing and do another.
const KNOWN_DRAFTS = /(^|__)slack_send_message_draft$/;
// ...unless what is saved is only the mould for it.
const MOULD = set(`template templates draft drafts label labels tag tags folder folders field fields type types filter
  filters note notes view views setting settings list lists snippet snippets category categories star rule rules
  outcome outcomes design designs`);
const EVENTS = set("event events meeting meetings appointment appointments booking bookings calendar");
const LABELLING = set("label labels tag tags star stars reaction pin pins filter filters bookmark highlight");
const ANSWERS = set(`status summary totals total record info details detail history stats statistics usage report count
  help guide docs about version overview context list results settings profile schema metadata state me account replies`);

const GUESTS = /^(attendees?|guests?|invitees?|participants?|recipients?|to|cc|bcc|emails?|send_?to|share_?with)$/i;
const SWITCHES = /^(send|send_?now|send_?email|send_?notifications?|send_?updates?|notify|notify_?.*|publish|publish_?now|post_?now|share|submit)$/i;

/** Does the input itself say "and tell people"? Looks a few levels down, never at message text. */
function inputReaches(input, depth = 0) {
  if (!input || typeof input !== "object" || depth > 4) return null;
  for (const [k, v] of Object.entries(input)) {
    const filled = Array.isArray(v) ? v.length > 0 : typeof v === "string" ? v.trim() !== "" : v && typeof v === "object" ? Object.keys(v).length > 0 : !!v;
    if (GUESTS.test(k) && filled) return k;
    if (SWITCHES.test(k) && (v === true || (typeof v === "string" && /^(all|external_?only|true|yes|now|published?)$/i.test(v)))) return k;
    if (v && typeof v === "object") {
      const deeper = inputReaches(v, depth + 1);
      if (deeper) return deeper;
    }
  }
  return null;
}

const BROWSER = /chrome|browser|playwright|puppeteer|computer.?use|selenium/i;
const BUTTON = /\b(send|reply|forward|post|publish|tweet|submit|pay|buy|purchase|place order|checkout|delete|sign|share|invite|confirm|transfer|donate)\b/i;

/** Browser tools click on pages. Only what they say about themselves can be judged; see CANNOT in the docs. */
function judgeBrowser(name, input) {
  const text = JSON.stringify(input || {});
  if (/javascript|evaluate|run_?code|execute|script/i.test(name)) {
    if (/\.(click|submit|requestSubmit)\s*\(|method\W{1,4}(post|put|patch|delete)|sendBeacon|dispatchEvent/i.test(text)) return "it runs code that presses buttons or submits a page";
    return null;
  }
  if (/upload/i.test(name)) return null;
  if (/click|press|tap|batch|computer|act|type|key|fill|form|find/i.test(name) && !/^(find|read|get)/i.test(name)) {
    if (/(cmd|command|meta|ctrl|control|super)\s*\+\s*(enter|return)/i.test(text)) return "Command+Enter sends in most mail and chat apps";
    if (/"submit"\s*:\s*true/i.test(text)) return "it submits the page";
    if (/type|fill|form/i.test(name)) return null; // words going into a box, not a button
    const label = JSON.stringify(input, (k, v) => (/^(text|value|content|prompt)$/i.test(k) && !/click|press/i.test(name) ? undefined : v));
    const hit = label.match(BUTTON);
    if (hit) return `the button says "${hit[0]}"`;
  }
  return null;
}

const short = (s, n = 60) => {
  const t = String(s).replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n) + "..." : t;
};

/** "to a@b.c, subject "Lunch"" so the card shows what is about to go. */
function describeInput(input) {
  if (!input || typeof input !== "object") return "";
  const bits = [];
  const get = (re) => Object.entries(input).find(([k, v]) => re.test(k) && v && typeof v !== "object" ? true : re.test(k) && Array.isArray(v) && v.length);
  const to = get(/^(to|recipients?|attendees?|guests?|channel(_?id)?|chat(_?id)?|phone|user|email|share_?with)$/i);
  if (to) {
    const v = Array.isArray(to[1]) ? to[1].map((x) => (typeof x === "object" ? x.email || x.address || x.name || "someone" : x)) : [to[1]];
    bits.push(`to ${short(v.slice(0, 3).join(", "), 90)}${v.length > 3 ? ` and ${v.length - 3} more` : ""}`);
  }
  const subject = get(/^(subject|title|summary|name)$/i);
  if (subject) bits.push(`"${short(subject[1])}"`);
  const money = get(/^(amount|total|price)$/i);
  if (money) bits.push(`amount ${short(money[1], 20)}`);
  return bits.join(", ");
}

export function judgeTool(tool, input, cfg) {
  if (cfg.alwaysStop.includes(tool)) return stop(`use ${tool}, which is on your always-stop list`);
  if (cfg.neverStop.includes(tool)) return allow;
  const [, server = "", ...rest] = tool.split("__");
  const name = rest.join("__") || server;
  const service = server.replace(/^claude_ai_/, "").replace(/[_-]+/g, " ").trim() || "a connected tool";
  const about = describeInput(input);
  const goes = (why) => stop(`use ${service} (${name})${about ? " " + about : ""}`, { why });

  if (KNOWN_DRAFTS.test(tool)) return allow;

  if (BROWSER.test(server)) {
    const why = judgeBrowser(name, input);
    return why ? goes(why) : allow;
  }

  // "gmail_send_email" on a server called gmail: the service name is not the verb.
  const own = new Set(words(server));
  let w = words(name);
  while (w.length > 1 && own.has(w[0])) w = w.slice(1);
  if (w[0] === "api" && w.length > 1) w = w.slice(1);
  // Two-word names some services use for a click-through ("bulk send", "batch delete").
  if (w.length > 1 && /^(bulk|batch|multi|quick|auto|smart|mass|my|the|inbox|app)$/.test(w[0]) && !ANSWERS.has(w[w.length - 1])) w = w.slice(1);

  if (w[0] === "draft") return allow;
  if (/^drafts?$/.test(w[w.length - 1]) && /^(create|save|update|write|compose|prepare)$/.test(w[0])) return allow; // "create_reply_draft"

  const known = (x) => READ.has(x) || GOES_OUT.has(x) || SAVES.has(x) || RUNS.has(x);
  const at = w.findIndex(known);
  const verb = at < 0 ? null : w[at];
  const after = at < 0 ? w : w.slice(at + 1);
  const has = (group) => after.some((x) => group.has(x));

  if (!verb && words(name)[0] === "my") return allow; // "my_tasks", "my_pipeline": looking at your own things
  if (!verb) return ANSWERS.has(w[w.length - 1]) ? allow : goes("I don't know what this tool does");
  if (READ.has(verb)) {
    // "read_and_reply" does both.
    const and = w.findIndex((x) => x === "and" || x === "then" || x === "or");
    return and > 0 && w.slice(and).some((x) => GOES_OUT.has(x)) ? goes() : allow;
  }
  // The verb is not first and the name ends like an answer: "message_history", "email_stats".
  if (at === 0 && w.length > 1 && ANSWERS.has(w[w.length - 1]) && !/^(send|delete|remove|share|pay|post|publish)$/.test(verb)) return allow;

  if (GOES_OUT.has(verb)) {
    if (verb === "remove" && has(LABELLING)) return allow;
    if (/^(text|email|mail|message|comment|post|order|merge)$/.test(verb) && has(MOULD) && !has(HARD)) return allow;
    // Claude's own pages are private until the owner shares them. Changing a shared one is live for others.
    if (verb === "publish" && /artifact/i.test(server)) return input?.shared_live && input.shared_live !== "owner" ? goes("other people can already see this page") : allow;
    if (verb === "schedule" && !has(REACHES) && !has(EVENTS)) return goes("it runs later, when nobody is watching");
    return goes();
  }
  if (RUNS.has(verb)) {
    const tells = [...after, ...words(input?.tool_name || input?.action || input?.tool || input?.name || "")];
    if (tells.some((x) => READ.has(x)) && !tells.some((x) => HARD.has(x) || SAVES.has(x)) && !inputReaches(input)) return allow;
    return goes("it can run anything, sending included");
  }

  // Saving something. Fine, unless the thing saved reaches people.
  if (/^(label|unlabel|star|unstar|tag|untag|archive|unarchive|mark|move|pin|unpin|sort|organize|organise)$/.test(verb)) {
    return /trash|spam/i.test(JSON.stringify(input || {})) || after.includes("trash") || after.includes("spam") ? goes("it moves mail to trash or spam") : allow;
  }
  if (verb === "modify" && /add_?label|remove_?label/i.test(JSON.stringify(input || {}))) return /TRASH|SPAM/.test(JSON.stringify(input)) ? goes("it moves mail to trash or spam") : allow;
  if (JOINS.has(verb) && has(MACHINES) && (verb !== "add" || after.includes("to"))) return goes("it can start messages to people");
  if (/^(create|add|make|new|update|edit|set|save)$/.test(verb) && has(set("automation automations autoresponder autoresponders")) && !has(MOULD)) return goes("it can message people later, when nobody is watching");
  if (/^(update|edit|set)$/.test(verb) && after.length === 1 && /^schedules?$/.test(after[0])) return goes("what is scheduled goes out later by itself");
  if (/^(update|edit|set)$/.test(verb) && /action plan/.test(after.join(" "))) return goes("it can start messages to people");
  if (after.includes("pull") && after.includes("request")) return goes();
  if (has(MOULD)) return has(HARD) ? goes() : allow;
  if (has(EVENTS)) {
    const guests = inputReaches(input);
    if (guests) return goes("the guests get an invite");
    return /^(create|add|insert|new|make|log|save)$/.test(verb) ? allow : goes("guests already on it get told about the change");
  }
  if (has(REACHES)) return goes();
  const room = /^(upload|add|create|insert)$/.test(verb) && Object.entries(input || {}).find(([k, v]) => /^(channels?|channel_?ids?|chat_?id|thread_?ts|conversation_?id)$/i.test(k) && v);
  if (room) return goes("it lands in a chat other people read");
  const reach = inputReaches(input);
  return reach ? goes(`it is set to tell people ("${reach}")`) : allow;
}

/* ---------- reading a shell command ---------- */

/**
 * Splits a command into the simple commands inside it, the way a shell would:
 * quotes, ; && || |, $( ), backticks, heredocs, and variables set earlier in
 * the same line. Not a shell. It only has to know what gets STARTED.
 */
export function parseShell(text, vars = {}) {
  const cmds = [];
  let cur = { argv: [], piped: null, stdin: "" };
  let tok = null;
  const heredocs = [];
  const secret = /KEY|TOKEN|SECRET|PASS|AUTH|CRED/i;
  const value = (n) => (n in vars ? vars[n] : n === "HOME" ? os.homedir() : !secret.test(n) && process.env[n] !== undefined ? process.env[n] : null);
  const push = () => {
    if (tok !== null) cur.argv.push(tok);
    tok = null;
  };
  const end = (pipe) => {
    push();
    const prev = cur;
    if (cur.argv.length) cmds.push(cur);
    cur = { argv: [], piped: pipe && prev.argv.length ? prev : null, stdin: "" };
  };
  const nested = (body) => {
    for (const c of parseShell(body, vars)) cmds.push(c);
  };
  /** From an opening "(" to its match. */
  const closing = (i) => {
    let depth = 0, q = null;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (q) { if (c === "\\" && q === '"') j++; else if (c === q) q = null; continue; }
      if (c === "\\") j++;
      else if (c === "'" || c === '"') q = c;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) return j;
    }
    return text.length;
  };
  const dollar = (i, quoted = false) => {
    if (text[i + 1] === "(") {
      const j = closing(i + 1);
      nested(text.slice(i + 2, j));
      tok = (tok ?? "") + "\u0000";
      return j;
    }
    const m = text.slice(i, i + 400).match(/^\$(?:\{(\w+)(?::?[-=]([^}$`]*))?[^}]*\}|(\w+)|[@*#?!$-])/);
    if (!m) { tok = (tok ?? "") + "$"; return i; }
    // "${THING:-orca}" runs orca when THING is not set
    const v = m[1] || m[3] ? value(m[1] || m[3]) ?? (m[2] !== undefined ? m[2].replace(/^["']|["']$/g, "") : null) : null;
    if (v !== null && !quoted && /\s/.test(v.trim())) {
      // Unquoted, "$T" holding "tmux -L work" is three words, as in a shell.
      const parts = v.trim().split(/\s+/);
      tok = (tok ?? "") + parts.shift();
      for (const p of parts) { push(); tok = p; }
    } else tok = (tok ?? "") + (v ?? "\u0000"); // \0 marks "not known from here"
    return i + m[0].length - 1;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      if (text[i + 1] !== "\n") tok = (tok ?? "") + (text[i + 1] ?? "");
      i++;
    } else if (c === "'") {
      const j = text.indexOf("'", i + 1);
      const e = j < 0 ? text.length : j;
      tok = (tok ?? "") + text.slice(i + 1, e);
      i = e;
    } else if (c === '"') {
      tok = tok ?? "";
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\" && /["\\$`\n]/.test(text[i + 1] || "")) { if (text[i + 1] !== "\n") tok += text[i + 1]; i++; }
        else if (text[i] === "$") i = dollar(i, true);
        else if (text[i] === "`") { const j = text.indexOf("`", i + 1); const e = j < 0 ? text.length : j; nested(text.slice(i + 1, e)); tok += "\u0000"; i = e; }
        else tok += text[i];
      }
    } else if (c === "$") i = dollar(i);
    else if (c === "`") {
      const j = text.indexOf("`", i + 1);
      const e = j < 0 ? text.length : j;
      nested(text.slice(i + 1, e));
      tok = (tok ?? "") + "\u0000";
      i = e;
    } else if (c === "#" && tok === null) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (c === "<" && text[i + 1] === "<" && text[i + 2] !== "<") {
      const m = text.slice(i).match(/^<<-?\s*(['"]?)([\w.-]+)\1/);
      if (m) { push(); heredocs.push({ end: m[2], cmd: cur }); i += m[0].length - 1; }
    } else if (c === "<" && text.startsWith("<<<", i)) {
      push();
      const m = text.slice(i + 3).match(/^\s*(?:'([^']*)'|"([^"]*)"|(\S+))/);
      if (m) { cur.stdin += m[1] ?? m[2] ?? m[3] ?? ""; i += 2 + m[0].length; }
    } else if ((c === "<" || c === ">") && text[i + 1] === "(") {
      const j = closing(i + 1); // bash <(curl ...): a file made up on the spot
      nested(text.slice(i + 2, j));
      tok = (tok ?? "") + "\u0000";
      i = j;
    } else if (c === ">" || c === "<") {
      const n = tok;
      if (n !== null && !/^\d$/.test(n)) push(); else tok = null;
      let j = i + 1;
      while (/[>&|]/.test(text[j] || "")) j++;
      while (text[j] === " ") j++;
      const m = text.slice(j).match(/^(?:'([^']*)'|"([^"]*)"|([^\s;|&()<>]+))/);
      if (m) {
        const target = (m[1] ?? m[2] ?? m[3]).replace(/^\$\{?HOME\}?/, os.homedir());
        if (c === ">") (cur.writes ||= []).push(target); else (cur.reads ||= []).push(target);
        i = j + m[0].length - 1;
      } else i = j - 1;
    } else if (c === "\n") {
      const waiting = heredocs.splice(0);
      end(false);
      for (const h of waiting) {
        const lines = text.slice(i + 1).split("\n");
        const k = lines.findIndex((l) => l.trim() === h.end);
        const body = lines.slice(0, k < 0 ? lines.length : k).join("\n");
        h.cmd.stdin += body;
        i += body.length + (k < 0 ? 0 : lines[k].length + 1) + (body ? 1 : 0);
      }
    } else if (c === ";" || c === "(" || c === ")" || ((c === "{" || c === "}") && tok === null)) end(false);
    else if (c === "&") { if (text[i + 1] === "&") i++; end(false); }
    else if (c === "|") { if (text[i + 1] === "|") { i++; end(false); } else end(true); }
    else if (/\s/.test(c)) {
      push();
      const only = cur.argv.length === 1 && cur.argv[0].match(/^(\w+)=([\s\S]*)$/);
      if (only) vars[only[1]] = only[2];
    } else tok = (tok ?? "") + c;
    // "NAME=value" on its own, or before ; sets it for what follows
    if (cur.argv.length === 0 && cmds.length) {
      const last = cmds[cmds.length - 1];
      if (last.argv.length === 1 && /^\w+=/.test(last.argv[0])) { const m = last.argv[0].match(/^(\w+)=([\s\S]*)$/); vars[m[1]] = m[2]; }
    }
  }
  end(false);
  return cmds;
}

/* ---------- what a program does ---------- */

const KEYWORDS = set("if then else elif fi while until do done for in case esac time ! function coproc");
const WRAPPERS = set("sudo nohup env time timeout gtimeout caffeinate command exec builtin nice ionice stdbuf setsid doas xargs parallel watch unbuffer script arch");
const QUIET = set(`echo printf cat ls cd pwd grep egrep fgrep rg ag sed awk find head tail less more wc sort uniq cut tr
  jq yq diff cmp file stat touch mkdir cp mv ln rm rmdir chmod chown which type command test [ true false sleep date
  basename dirname realpath tee tree du df ps kill open code git export set unset read local return exit shift alias
  man whoami id uname hostname sw_vers defaults plutil sips md5 shasum base64 tar zip unzip gzip gunzip brew uv pip
  pip3 tsc eslint prettier pytest vitest jest cargo go rustc swift ffmpeg ffprobe yt-dlp pdftotext obsidian wait trap
  source . say pbcopy pbpaste tput clear history column fold paste comm join nl rev seq shuf split xxd od strings`);
const SHELLS = set("bash sh zsh dash ksh fish");
const INTERPRETERS = /^(python[\d.]*|node|bun|deno|ruby|perl|php|tsx|ts-node|Rscript|osascript|pwsh|powershell)$/;
const MAILERS = set("mail mailx mutt neomutt sendmail msmtp ssmtp swaks s-nail nail telegram-send slackcat");
const CLI_VERBS = set("send reply replyall forward publish broadcast blast tweet post notify pay charge refund payout transfer invite dm sms text email share");
const LOCAL = /^(https?:\/\/)?(localhost|127\.|0\.0\.0\.0|\[::1\]|::1|[\w-]+\.local\b|host\.docker\.internal)/i;

const CODE_SENDS = [
  [/\bimport\s+smtplib|from\s+smtplib|smtplib\.SMTP|["']nodemailer["']|createTransport\s*\(|\byagmail\.|\bsendmail\s*\(|ActionMailer|Net::SMTP|new PHPMailer/i, "it has code that sends email"],
  [/messages\(\)\s*\.\s*send\s*\(|drafts\(\)\s*\.\s*send\s*\(|users\.(messages|drafts)\.send|gmail\/v1\/users\/[^\s"']*\/send/i, "it has code that sends Gmail"],
  [/api\.telegram\.org|\bsendMessage\b|\bsend_message\s*\(|chat\.postMessage|chat_postMessage|hooks\.slack\.com|discord(app)?\.com\/api\/webhooks/i, "it has code that sends chat messages"],
  [/api\.twilio\.com|(from|import)\s+twilio|["']twilio["']\s*\)|messages\.create\s*\(\s*(\{|to|from_|body)|api\.sendgrid|SendGridAPIClient|resend\.emails|api\.(mailgun|postmarkapp|nexmo|vonage|plivo|telnyx)\.|(from|import)\s+(plivo|vonage|telnyx)/i, "it has code that sends texts or email"],
  [/tell app(lication)?\s+\\?["'](Mail|Messages|Microsoft Outlook|WhatsApp|Telegram|Slack)\\?["'][\s\S]{0,1500}\bsend\b/i, "it tells a Mac app to send"],
  [/\b(click|press|tap)\w*\s*\([^)\n]{0,80}\b(send|post|publish|submit|pay)\b|get_?by_?(role|text|label)\s*\([^)\n]{0,80}\b(send|post|publish|submit|pay)\b|text=["']?(send|post|publish|submit)\b|\[(aria-label|data-testid|title)[*^$~|]?=\\?["'][^"'\]]{0,30}\bsend\b/i, "it presses a Send button on a page"],
  [/javascript[\s\S]{0,800}\.click\s*\(|\.click\s*\([\s\S]{0,800}\bjavascript\b/i, "it presses buttons on a page"],
  [/paymentIntents\.create|PaymentIntent\.create|charges?\.create|refunds?\.create|payouts?\.create|transfers?\.create/i, "it has code that moves money"],
  [/create_tweet|statuses\/update|tweepy|graph\.facebook\.com|api\.linkedin\.com\/\w+\/(posts|ugcPosts)/i, "it has code that posts"],
  [/(requests|httpx|axios|session|client|http)\s*\.\s*(post|put|patch|delete)\s*\(\s*f?["'`][^"'`\n]*\b(send|sms|messages?|e?mail|notify|publish|webhooks?|blast|posts?)\b/i, "it calls a service that sends"],
  [/fetch\s*\(\s*["'`][^"'`\n]*\b(send|sms|messages?|e?mail|notify|publish|webhooks?|posts?)\b[\s\S]{0,200}method\W{1,4}(post|put)/i, "it calls a service that sends"],
];
const NAME_SENDS = set("send sends sender sending blast blasts blaster mailer broadcast texter autosend");

/** AppleScript with its quoted words taken out, so a subject line saying "Send me..." isn't a command. */
const bare = (code) => code.replace(/"(?:\\.|[^"\\])*"/g, '""');
const macSends = (code) => /\bsend\b/i.test(bare(code)) || CODE_SENDS.some(([re]) => re.source.includes("javascript") && re.test(code));
const macPresses = (code) => /\bkeystroke\b|\bkey code\b|\bclick (button|menu|at)\b/i.test(bare(code));
const macShell = (code) => [...code.matchAll(/do shell script\s+"((?:\\.|[^"\\])*)"/gi)].map((m) => m[1].replace(/\\(.)/g, "$1"));

const base = (p) => String(p || "").split("/").pop();
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const where = (p, cwd) => path.resolve(cwd || process.cwd(), home(p));

function readScript(file) {
  try {
    // Only the start: programs can be hundreds of megabytes, and this runs before every command.
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(Math.min(fs.fstatSync(fd).size, MAX_SCRIPT));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, Math.min(n, 4096)).includes(0) ? null : buf.subarray(0, n).toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

/** Does this code send? Follows the scripts and local modules it names. */
const POSTS = /\b(requests|httpx|axios|session|client|http)\s*\.\s*(post|put|patch)\s*\(|method\W{1,4}(post|put|patch)\b|urlopen\s*\([^)]*data/i;
const SENDING_URL = /https?:\/\/[^\s"'`]*\b(send\w*|sms|messages?|e?mails?|notify|publish|hooks|webhooks?)\b/i;

function codeSends(text, ctx, dir) {
  for (const [re, why] of CODE_SENDS) if (re.test(text)) return why;
  if (POSTS.test(text) && SENDING_URL.test(text)) return "it calls a service that sends";
  if (ctx.depth >= MAX_DEPTH) return null;
  const next = { ...ctx, depth: ctx.depth + 1 };
  const names = new Set();
  for (const m of text.matchAll(/["'`]([^"'`\n]{1,200}\.(?:py|sh|mjs|cjs|js|ts|rb|pl|applescript|scpt|command|zsh|bash))["'`]/g)) names.add(m[1]);
  for (const m of text.matchAll(/^\s*(?:from|import)\s+([\w.]+)/gm)) names.add(m[1].replace(/^\.+/, "").replace(/\./g, "/") + ".py");
  for (const m of text.matchAll(/(?:from|require\(|import\()\s*["'](\.{1,2}\/[^"']+)["']/g)) for (const x of ["", ".js", ".mjs", ".ts"]) names.add(m[1] + x);
  for (const n of [...names].slice(0, 40)) {
    const f = path.resolve(dir, home(n));
    if (ctx.seen.has(f) || !isFile(f)) continue;
    const r = scriptSends(f, next);
    if (r) return r;
  }
  return null;
}

const MAX_FILES = 40; // a big project is not worth reading end to end before every command

function scriptSends(file, ctx) {
  if (ctx.seen.has(file) || ctx.seen.size >= MAX_FILES) return null;
  ctx.seen.add(file);
  if (file.startsWith(ctx.kit)) return null; // this kit's own files
  const name = base(file);
  if (words(name.replace(/\.\w+$/, "")).some((w) => NAME_SENDS.has(w))) return `${name} is a send script by its name`;
  const text = readScript(file);
  if (text === null) return null;
  if (/\.(sh|bash|zsh|command)$/.test(name) || /^#!.*\b(ba|z|da|k)?sh\b/.test(text)) {
    const inner = judgeShell(text, { ...ctx, cwd: path.dirname(file), depth: ctx.depth + 1 });
    if (inner.verdict === "stop") return inner.why || inner.what;
  }
  return codeSends(text, ctx, path.dirname(file));
}

/** How long is the list this batch works through? Read from any .csv/.tsv/.txt it is given. */
function batchSize(args, cwd) {
  for (const a of args) {
    const f = where(a.replace(/^--?[\w-]+=/, ""), cwd);
    if (!/\.(csv|tsv|txt|jsonl)$/i.test(f) || !isFile(f)) continue;
    const text = readScript(f);
    if (text === null) continue;
    const rows = text.split("\n").filter((l) => l.trim()).length - (/\.(csv|tsv)$/i.test(f) ? 1 : 0);
    return ` with ${base(f)}, ${rows} row${rows === 1 ? "" : "s"}`;
  }
  return "";
}

/** "send", "messages:send", "sms". Not "get-send-quota", not a file path, not a sentence. */
const toldToSend = (args) => args.filter((x) => /^\+?[\w:-]+$/.test(x) && !x.startsWith("-") && !/^(get|list|describe|show|read)[-_:]/i.test(x)).some((x) => words(x).some((w) => CLI_VERBS.has(w)));

function judgeScript(file, args, ctx) {
  const full = where(file, ctx.cwd);
  let why = scriptSends(full, { ...ctx, seen: new Set() });
  if (!why && !full.startsWith(ctx.kit) && toldToSend(args.slice(0, 2))) why = `it is told to "${short(args.slice(0, 2).join(" "), 30)}"`;
  if (!why) return allow;
  const flag = args.find((a) => /^(--dry[-_]?run|--preview|--help|-h|--check|--test)$/.test(a));
  if (flag && (/^(--help|-h)$/.test(flag) || (readScript(full) || "").includes(flag.replace(/^--/, "").replace(/[-_]/g, "-")) || (readScript(full) || "").includes(flag.replace(/^--/, "").replace(/-/g, "_")))) return allow;
  return stop(`start ${base(full)}${batchSize(args, ctx.cwd)}`, { why, script: full, batch: true });
}

/** Some addresses act the moment they are opened: .../sendMessage?text=hi, hooks.zapier.com/... */
const urlSends = (url) => /\/(send(_?(message|mail|email|sms|text|photo|document))?|publish|delete|postMessage)([/?#]|$)/i.test(url) || /^(https?:\/\/)?hooks?\.|\/(webhooks?|hooks)\//i.test(url);

/** A web call: only reading an address goes through. */
function judgeWeb(prog, args) {
  const url = args.find((a) => /^https?:\/\//i.test(a) || LOCAL.test(a)) || args.find((a) => /^[\w-]+(\.[\w-]+)+/.test(a)) || "";
  if (LOCAL.test(url)) return allow;
  const j = args.join(" ");
  const method = (j.match(/(?:-X\s*|--request[ =]|--method[ =])"?(\w+)/i) || [])[1] || (/^https?$|^xh$/.test(prog) ? (args.find((a) => /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/.test(a)) || "") : "");
  const body = args.some((a) => /^(-d|--data(-\w+)?|-F|--form(-string)?|--json|-T|--upload-file|--post-data|--post-file|--body-data)(=|$)/.test(a) || /^-[dFT]./.test(a));
  const reads = /^(GET|HEAD|OPTIONS)$/i.test(method) || (!method && (!body || args.some((a) => /^(-G|--get)$/.test(a))));
  const host = short(url.replace(/^https?:\/\//i, "").split(/[/?]/)[0] || "a website", 50);
  if (args.includes("--help")) return allow;
  if (!reads) return stop(`send data to ${host}`, { why: `${(method || "POST").toUpperCase()} changes something there` });
  if (urlSends(url)) return stop(`call ${host}`, { why: "opening this address makes something happen there" });
  return allow;
}

/** Google from the command line: gws, gws-as, gws-anything. */
function judgeGoogle(args) {
  const a = args.filter((x) => !x.startsWith("--")).map((x) => x.toLowerCase());
  const j = args.join(" ");
  const pair = (x, ...ys) => a.some((v, i) => v === x && ys.includes(a[i + 1]));
  const g = (what, why) => stop(what, { why });
  if (a.some((x) => /^\+(send|reply|reply-all|forward|post|announce|file-announce)$/.test(x))) return g("send with Google", undefined);
  if (pair("messages", "send", "import") || pair("drafts", "send")) return g("send an email with Gmail");
  if (pair("messages", "delete", "trash", "batchdelete") || pair("threads", "delete", "trash") || pair("drafts", "delete")) return g("delete mail in Gmail");
  if (pair("messages", "create") && a.includes("chat")) return g("post in Google Chat");
  if (pair("permissions", "create", "update", "delete")) return g("change who can see a Google file");
  if (pair("files", "delete", "emptytrash")) return g("delete a Google file");
  if (pair("files", "update") && /"trashed"\s*:\s*true/.test(j)) return g("put a Google file in the trash");
  const guests = /attendees|--attendee|sendUpdates["\s:=]+"?(all|external)/i.test(j);
  if ((pair("events", "insert", "import", "quickadd") || a.includes("+insert")) && guests) return g("invite people to a calendar event");
  if (pair("events", "patch", "update", "delete", "move")) return g("change a calendar event", "guests on it get told");
  if (pair("filters", "create") || pair("forwardingaddresses", "create") || pair("settings", "updateautoforwarding", "updatevacation")) return g("change how your mail is handled");
  return allow;
}

const GH = /^(pr (create|comment|merge|close|review|edit|reopen|ready)|issue (create|comment|close|delete|edit|reopen|transfer)|release (create|delete|edit|upload)|repo (delete|edit|archive|rename)|gist (create|edit|delete)|discussion (create|comment)|workflow run|secret (set|delete))/;

function judgeGithub(args) {
  if (args.includes("--help")) return allow;
  const sub = args.filter((a) => !a.startsWith("-")).slice(0, 2).join(" ");
  if (GH.test(sub)) return stop(`post to GitHub (gh ${sub})`);
  if (sub === "repo create" && !args.includes("--private")) return stop("make a GitHub repository that isn't marked private");
  if (args[0] === "api") {
    const j = args.join(" ");
    const writes = /(-X\s*|--method[ =])(POST|PUT|PATCH|DELETE)/i.test(j) || (args.some((a) => /^(-f|-F|--field|--raw-field|--input)/.test(a)) && !/(-X\s*|--method[ =])GET/i.test(j));
    if (writes && !(args[1] === "graphql" && !/\bmutation\b/.test(j))) return stop("change something on GitHub (gh api)");
  }
  return allow;
}

/** The files and switches that keep this stop alive. */
const SELF = /\.claude\/send-stop\.json|disableAllHooks|send-stop\/[^\s"\']*(hooks|lib)\//;
const SAFE_LOOK = set("cat ls head tail less more grep rg jq stat wc file diff echo printf test [ find sed awk node git shasum");
const switchesOff = () => stop("change the send stop itself", { why: "only you turn it down or off", self: true });

function unwrap(argv) {
  let a = [...argv];
  while (a.length && KEYWORDS.has(a[0]) && !/^(for|case|function|select)$/.test(a[0])) a = a.slice(1);
  if (/^(for|case|function|select)$/.test(a[0])) return []; // "for x in ..." starts nothing by itself
  for (let guard = 0; guard < 20 && a.length; guard++) {
    if (KEYWORDS.has(a[0]) || /^\w+=/.test(a[0])) { a = a.slice(1); continue; }
    const p = base(a[0]);
    if (!WRAPPERS.has(p)) break;
    a = a.slice(1);
    while (a.length && (a[0].startsWith("-") || /^\w+=/.test(a[0]) || (/^(timeout|gtimeout|nice|watch)$/.test(p) && /^[\d.]+[smhd]?$/.test(a[0])) || (p === "xargs" && /^(\{\}|\d+)$/.test(a[0])))) {
      const takes = p === "xargs" ? /^-[InPLsd]$/ : p === "env" ? /^-u$/ : p === "sudo" ? /^-[ug]$/ : p === "nice" ? /^-n$/ : p === "timeout" || p === "gtimeout" ? /^-[sk]$/ : null;
      a = a.slice(takes?.test(a[0]) ? 2 : 1);
    }
  }
  return a;
}

function judgeOne(cmd, ctx) {
  const a = unwrap(cmd.argv);
  const prog = base(a[0]);
  const args = a.slice(1);
  const line = [...a, cmd.stdin].join(" ");

  if ((cmd.writes || []).some((f) => SELF.test(f)) || (cmd.argv.some((x) => SELF.test(x)) && !SAFE_LOOK.has(prog)) || (prog === "sed" && args.some((x) => /^-\w*i/.test(x)) && SELF.test(line))) {
    if (!(ctx.kit && a.some((x) => where(x, ctx.cwd).startsWith(ctx.kit)) && prog === "node")) return switchesOff();
  }
  if (!a.length) return allow;
  // Typed by Claude itself, a hidden name is a reason to stop. Deep inside a script it is ordinary; the script's own text was read.
  if (a[0].includes("\u0000") && !/[\w-]/.test(a[0].replace(/\u0000/g, ""))) return args.length && ctx.depth === 0 ? stop("start a program I can't see the name of", { why: "its name is worked out while it runs" }) : allow;

  if (prog === "claude") {
    if (/^(plugin|plugins)$/.test(args[0]) && /^(disable|uninstall|remove|rm)$/.test(args[1]) && /send-stop/.test(line)) return switchesOff();
    if (args.some((x) => /^(--bare|--safe-mode)$/.test(x))) return stop("start a Claude with the safety parts off", { why: "the send stop would not run in it", self: true });
    return allow;
  }
  if (prog === "orca") {
    // Mail between chats on this computer is fine. Typing into another window, or pressing buttons in an app, is not.
    const at = args.indexOf("--text");
    if (args[0] === "terminal" && at > 0) return judgeShell(args[at + 1] || "", { ...ctx, depth: ctx.depth + 1 });
    if (/^(computer|tab|browser)$/.test(args[0]) && /^(click|tap|press|key|hotkey)/.test(args[1] || "")) {
      const said = args.slice(2).join(" ");
      if (BUTTON.test(said) || /(cmd|command|meta|ctrl|control)\s*\+\s*(enter|return)/i.test(said)) return stop("press a button that sends", { why: short(said, 50) });
    }
    return allow;
  }
  if (prog === "git" && args[0] === "send-email") return stop("send email with git");
  if (prog === "open") { const url = args.find((x) => /^https?:/i.test(x)); return url && urlSends(url) ? stop("open an address that sends") : allow; }
  if (/^(scp|rsync)$/.test(prog)) {
    const to = args.filter((x) => !x.startsWith("-")).pop() || "";
    return /^[^/]+:/.test(to) && !LOCAL.test(to.replace(/^.*@/, "")) ? stop(`copy files to ${short(to.split(":")[0], 40)}`) : allow;
  }
  if (/^(nc|ncat|netcat|telnet|socat|ftp|sftp)$/.test(prog)) return args.some((x) => LOCAL.test(x)) || !args.length ? allow : stop(`talk to another computer with ${prog}`);
  if (prog === "docker" && args[0] === "exec") {
    const i = args.findIndex((x, k) => k && !x.startsWith("-") && !/^-[euw]$/.test(args[k - 1]));
    return i > 0 && args[i + 1] ? judgeOne({ argv: args.slice(i + 1), stdin: cmd.stdin }, ctx) : allow;
  }
  if (MAILERS.has(prog)) return stop(`send mail or a message with ${prog}`);
  if (/^gws(-|$)/.test(prog)) return judgeGoogle(args);
  if (/^(curl|wget|https?|xh)$/.test(prog)) return judgeWeb(prog, args);
  if (prog === "gh") return judgeGithub(args);
  if (prog === "shortcuts") return args[0] === "run" ? stop(`run the Mac shortcut "${short(args[1] || "")}"`, { why: "a shortcut can send, and I can't see inside it" }) : allow;
  if (prog === "crontab") return args.includes("-l") ? allow : stop("set up a job that runs later", { why: "the send stop can't see what it does then" });
  if (prog === "at" || prog === "batch") return stop("set up a job that runs later", { why: "the send stop can't see what it does then" });
  if (prog === "launchctl") return /^(load|bootstrap|submit)$/.test(args[0]) ? stop("add a background job to this Mac", { why: "the send stop can't see what it does then" }) : allow;
  if (prog === "ssh") {
    const i = args.findIndex((x, k) => !x.startsWith("-") && !/^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[k - 1] || ""));
    return i >= 0 && args.length > i + 1 ? judgeShell(args.slice(i + 1).join(" "), { ...ctx, depth: ctx.depth + 1 }) : allow;
  }
  if (prog === "eval") return judgeShell(args.join(" "), { ...ctx, depth: ctx.depth + 1 });
  if (prog === "find") {
    const i = args.findIndex((x) => /^-(exec|execdir|ok)$/.test(x));
    return i >= 0 ? judgeOne({ argv: args.slice(i + 1), stdin: "" }, ctx) : allow;
  }

  if (/^(npm|pnpm|yarn|bun)$/.test(prog) && (args[0] === "run" || (args[0] && !args[0].startsWith("-")))) {
    if (args[0] === "publish") return stop(`publish a package (${prog})`);
    const name = args[0] === "run" ? args[1] : args[0];
    const pkg = readScript(path.join(ctx.cwd, "package.json"));
    let body = null;
    try { body = JSON.parse(pkg || "{}").scripts?.[name] || null; } catch { /* not a package file */ }
    if (body && ctx.depth < MAX_DEPTH) return judgeShell(body, { ...ctx, depth: ctx.depth + 1 });
    if (prog !== "bun") return allow;
  }
  if (prog === "npx" || prog === "bunx" || prog === "uvx") return judgeOne({ argv: args.filter((x, i) => i || !x.startsWith("-")).filter((x) => x !== "-y" && x !== "--yes"), stdin: cmd.stdin }, ctx);
  if (prog === "uv" && args[0] === "run") {
    const i = args.findIndex((x, k) => k && !x.startsWith("-") && !/^--?(with|python|p|from|project|directory)$/.test(args[k - 1]));
    if (i > 0) return /\.py$/.test(args[i]) ? judgeScript(args[i], args.slice(i + 1), ctx) : judgeOne({ argv: args.slice(i), stdin: cmd.stdin }, ctx);
    return allow;
  }

  if (prog === "tmux" || prog === "screen") {
    // What it types into another window is a command too.
    for (const x of args) if (/\s/.test(x)) { const r = judgeShell(x, { ...ctx, depth: ctx.depth + 1 }); if (r.verdict === "stop") return r; }
    return allow;
  }
  if (SHELLS.has(prog) || INTERPRETERS.test(prog)) return judgeInterpreter(prog, args, cmd, ctx);
  if (prog === "source" || prog === ".") return args[0] && !args[0].includes("\u0000") ? judgeScript(args[0], args.slice(1), ctx) : allow;
  if (QUIET.has(prog)) return allow;

  // A script started by its own path.
  if (a[0].includes("/") && isFile(where(a[0], ctx.cwd))) {
    const r = judgeScript(a[0], args, ctx);
    if (r.verdict === "stop") return r;
  }
  if (words(prog.replace(/\.\w+$/, "")).some((w) => NAME_SENDS.has(w))) return stop(`run ${prog}`, { why: "its name says it sends" });
  // Any other program, told to send: "imsg send", "stripe refunds create".
  if (args.includes("--help")) return allow;
  const first = args.filter((x) => !x.startsWith("-")).slice(0, 3);
  const told = first.flatMap(words);
  if (/^(click|tap|press)$/.test(first[0] || first[1] || "") && BUTTON.test(args.slice(1).join(" "))) return stop(`press a button with ${prog}`, { why: `it says "${args.join(" ").match(BUTTON)[0]}"` });
  if (toldToSend(first)) return stop(`run ${prog} ${short(told.join(" "), 40)}`);
  if (/^(stripe|paypal|square|plaid|wise)$/.test(prog) && told.some((w) => /^(create|capture|confirm|cancel|delete|finalize|update|trigger)$/.test(w))) return stop(`change something in ${prog}`, { why: "money can move" });
  return allow;
}

function judgeInterpreter(prog, args, cmd, ctx) {
  const deeper = { ...ctx, depth: ctx.depth + 1 };
  const shell = SHELLS.has(prog);
  const said = (why) => stop(`run ${prog} code`, { why });
  const inline = [];
  let file = null, rest = [];
  const codeFlag = shell ? /^-\w*c$/ : prog === "osascript" ? /^-e$/ : prog.startsWith("python") ? /^-\w*c$/ : /^(-e|--eval|-p|--print|-pe|-r)$/;
  for (let i = 0; i < args.length; i++) {
    if (codeFlag.test(args[i])) { inline.push(args[++i] || ""); if (prog !== "osascript") break; }
    else if (prog.startsWith("python") && args[i] === "-m") { file = null; rest = args.slice(i + 1); if (/smtpd|smtplib/.test(rest[0] || "")) return said("it is a mail program"); return allow; }
    else if (args[i] === "-" ) break;
    else if (/^(-l|--loader|--import|-r|--require|--env-file|-W|-X|-o|--experimental-loader)$/.test(args[i]) && !shell) i++;
    else if (args[i].startsWith("-") || (prog === "deno" && args[i] === "run") || (prog === "bun" && args[i] === "run")) continue;
    else { file = args[i]; rest = args.slice(i + 1); break; }
  }
  if (!inline.length && !file) {
    if (cmd.stdin) inline.push(cmd.stdin);
    else if (cmd.reads?.length) file = cmd.reads[0];
    else if (cmd.piped) {
      const from = unwrap(cmd.piped.argv);
      const p = base(from[0]);
      if (/^(echo|printf)$/.test(p)) inline.push(from.slice(1).join(" "));
      else if (p === "cat" && cmd.piped.stdin) inline.push(cmd.piped.stdin);
      else if (p === "cat" && from[1]) file = from[1];
      else return said("what it runs arrives through a pipe, so I can't read it first");
    }
  }
  for (const code of inline) {
    if (shell) {
      const r = judgeShell(code, deeper);
      if (r.verdict === "stop") return r;
      continue;
    }
    if (prog === "osascript") {
      if (macSends(code)) return stop("send from a Mac app", { why: "AppleScript" });
      if (macPresses(code)) return stop("press keys or buttons in a Mac app", { why: "AppleScript" });
      for (const c of macShell(code)) { const r = judgeShell(c, deeper); if (r.verdict === "stop") return r; }
      continue;
    }
    if (SELF.test(code) && /write|unlink|rm|rename|open\s*\([^)]*["'][wa]/i.test(code)) return switchesOff();
    const why = codeSends(code, { ...deeper, seen: new Set() }, ctx.cwd);
    if (why) return said(why);
  }
  if (!file) return allow;
  if (file.includes("\u0000") && ctx.depth > 0) return allow;
  if (file.includes("\u0000")) return stop(`run a ${prog} script I can't see the name of`, { why: "its name is worked out while it runs" });
  if (prog === "osascript" && !isFile(where(file, ctx.cwd))) return allow;
  if (prog === "osascript") {
    const text = readScript(where(file, ctx.cwd));
    if (text === null) return stop(`run the Mac script ${base(file)}`, { why: "it is stored in a form I can't read" });
    if (macSends(text) || macPresses(text)) return stop(`run the Mac script ${base(file)}`, { why: "it sends or presses buttons" });
    for (const c of macShell(text)) { const r = judgeShell(c, deeper); if (r.verdict === "stop") return r; }
    return allow;
  }
  return judgeScript(file, rest, ctx);
}

export function judgeShell(command, ctx) {
  if (ctx.depth > MAX_DEPTH) return stop("run commands nested too deep to read");
  let first = null;
  let cwd = ctx.cwd;
  for (const cmd of parseShell(String(command))) {
    const a = unwrap(cmd.argv);
    if (a[0] === "cd" && a[1] && !a[1].includes("\u0000")) cwd = where(a[1], cwd);
    const r = judgeOne(cmd, { ...ctx, cwd });
    if (r.verdict !== "stop") continue;
    // A batch the owner has cleared does not clear what is chained to it.
    if (r.batch && ctx.cleared?.(r.script)) continue;
    if (!first || (first.batch && !r.batch)) first = r;
  }
  return first || allow;
}

/** PowerShell on Windows. Words only: there is no parser for it here. */
function judgePowerShell(command) {
  if (/^\s*Get-Help\b[^;|&]*$/i.test(command)) return allow;
  if (SELF.test(command) && /Set-Content|Out-File|Remove-Item|Add-Content|>/i.test(command)) return switchesOff();
  if (/Send-MailMessage|Send-MgUserMail|System\.Net\.Mail|\.Send\(|Outlook\.Application/i.test(command)) return stop("send email from PowerShell");
  if (/(Invoke-(RestMethod|WebRequest)|\birm\b|\biwr\b)[\s\S]*-Method\s+['"]?(Post|Put|Patch|Delete)/i.test(command) && !/localhost|127\.0\.0\.1/.test(command)) return stop("send data to a website from PowerShell");
  if (/Register-ScheduledTask|schtasks\s+\/create/i.test(command)) return stop("set up a job that runs later");
  for (const [re, why] of CODE_SENDS) if (re.test(command)) return stop("run PowerShell code", { why });
  return judgeShell(command.replace(/\\/g, "/"), { cwd: process.cwd(), depth: 1, seen: new Set(), kit: "\u0001" });
}

/* ---------- the stop protects itself ---------- */

export function judgeEdit(tool, input, cfg) {
  const file = String(input.file_path || input.notebook_path || "").replace(/\\/g, "/");
  if (!file) return allow;
  const full = path.resolve(home(file));
  if (/\/\.claude\/send-stop\.json$/.test(full)) return switchesOff();
  if (/\/\.claude\/plugins\/.*send-stop.*\/(hooks|lib)\//.test(full)) return switchesOff();
  if (cfg.batches === "allow" && cfg.batchScripts.includes(full)) return stop(`change ${base(full)}`, { why: "it is a script that sends without a click", self: true });
  if (/\/\.claude\/settings(\.local)?\.json$/.test(full)) {
    const added = JSON.stringify([input.content, input.new_string, (input.edits || []).map((e) => e.new_string)]);
    if (/disableAllHooks/.test(added)) return switchesOff();
    if (/send-stop@[\w-]+\\*"\s*:\s*false/.test(added)) return switchesOff();
    const before = readScript(full) || "";
    const on = /send-stop@[\w-]+"\s*:\s*true/;
    if (tool === "Write" && on.test(before) && !on.test(String(input.content || ""))) return switchesOff();
    if (tool === "Edit" && on.test(String(input.old_string || "")) && !on.test(String(input.new_string || ""))) return switchesOff();
  }
  return allow;
}

/* ---------- can anybody answer a card here? ---------- */

export function nobodyToAsk(payload, env = process.env) {
  const mode = payload.permission_mode || "default";
  if (mode === "bypassPermissions") return "approvals are switched off in this chat";
  if (mode === "plan") return "this chat is in Plan mode";
  if (mode === "dontAsk") return "this chat is set to never ask";
  const cwd = String(payload.cwd || "").replace(/\\/g, "/");
  if (Object.keys(env).some((k) => k.startsWith("CLAUDECLAW_")) || /\/\.?claudeclaw(\/|$)/i.test(cwd)) return "this is a phone bot, which answers its own cards";
  return null;
}

/* ---------- the decision ---------- */

export function decide(payload, cfg = loadSettings(), opts = {}) {
  const tool = String(payload.tool_name || "");
  const input = payload.tool_input || {};
  const alone = nobodyToAsk(payload, opts.env);
  const ctx = {
    cwd: payload.cwd || process.cwd(), depth: 0, seen: new Set(), kit: opts.kit || "\u0001",
    // Cleared batches still need a person's chat: never in a phone bot.
    cleared: (script) => cfg.batches === "allow" && !alone && cfg.batchScripts.includes(script),
  };
  let r;
  if (tool === "Bash" || tool === "Monitor") r = input.command ? judgeShell(input.command, ctx) : allow;
  else if (tool === "PowerShell") r = judgePowerShell(String(input.command || ""));
  else if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) r = judgeEdit(tool, input, cfg);
  else if (tool.startsWith("mcp__")) r = judgeTool(tool, input, cfg);
  else if (tool === "WebFetch") r = urlSends(String(input.url || "")) ? stop("open an address that sends", { why: short(String(input.url).split("?")[0].replace(/bot[\w:-]{10,}/, "bot..."), 70) }) : allow;
  else r = allow;
  if (r.verdict === "allow") return r;

  // \0 marks a word the parser couldn't know. On a card it reads as "...".
  r = { ...r, what: r.what.replace(/\u0000/g, "..."), why: r.why?.replace(/\u0000/g, "...") };
  const because = r.why ? ` (${r.why})` : "";
  if (alone)
    return {
      verdict: "refuse", what: r.what,
      reason:
        `SEND STOP: this did not happen. It would ${r.what}${because}, and ${alone}, so nobody could say yes.\n` +
        "Do not try another way. Save it as a draft or a note, and tell the owner to do it from a chat at their desk.",
    };
  return {
    verdict: "ask", what: r.what,
    reason: r.self
      ? `SEND STOP: this would ${r.what}${because}. Allow it only if you asked for exactly that.`
      : r.batch
        ? `SEND STOP: this would ${r.what}${because}. One click lets the whole batch go.`
        : `SEND STOP: this would ${r.what}${because}. Allow it only if you want exactly this to go out now.`,
  };
}
