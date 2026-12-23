// Reads a PowerShell line far enough to say which commands it runs, with
// which options, on which files. The guard (hooks/guard.mjs) decides from that.
//
// A pattern over the text is enough for Bash. It is not for PowerShell, which
// has many names for one command (ri, rm, del and rd are all Remove-Item),
// takes options cut short (-r, -fo), and on Windows has other ways to say the
// same thing: cmd /c, powershell -Command, a .NET call. Reading the commands
// also keeps a note about "123 Oak Rd" from looking like a delete.
//
// It reads, it never runs. It knows what a variable holds only when the same
// line says so, and half a command is read as far as it goes.

/** Every name for the commands the guard cares about. */
const ALIASES = new Map(
  Object.entries({
    "remove-item": "ri rm rmdir del erase rd unlink",
    "clear-content": "clc",
    "set-content": "sc",
    "add-content": "ac",
    "new-item": "ni",
    "set-item": "si",
    "set-itemproperty": "sp",
    "move-item": "mi mv move",
    "rename-item": "rni ren",
    "tee-object": "tee",
    "get-item": "gi",
    "get-content": "gc cat type",
    "get-childitem": "gci ls dir",
    "resolve-path": "rvpa",
    "write-output": "echo write",
    "foreach-object": "% foreach",
    "where-object": "? where",
    "select-object": "select",
    "sort-object": "sort",
    "set-location": "sl cd chdir",
    "push-location": "pushd",
    "invoke-expression": "iex",
    "start-process": "saps start",
    pwsh: "powershell",
    bash: "sh zsh",
    sudo: "gsudo",
  }).flatMap(([name, short]) => short.split(" ").map((s) => [s, name]))
);

const KEYWORDS = /^(?:return|throw|exit|else|elseif|do|try|finally|catch|begin|process|end|!|-not|\.)$/i;
const DEEPEST = 40; // brackets inside brackets; nobody writes more
const SHELLS_DEEP = 4; // cmd /c inside powershell -Command inside ...
const LONGEST_VALUE = 2000; // a path or a command, not a page of text

/**
 * One way to write what PowerShell takes in several: slashes for backslashes,
 * straight quotes and dashes for the curly ones it also accepts, "~" for every
 * name of the home folder, and a line carried over with a backtick made whole.
 */
export function plain(text) {
  return String(text)
    .replace(/[\u2018-\u201b]/g, "'")
    .replace(/[\u201c-\u201e]/g, '"')
    .replace(/[\u2013-\u2015]/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/`\r?\n/g, " ")
    .replace(/\\/g, "/")
    .replace(/\$\{([\w:]+)\}/g, (_, name) => `$${name}`)
    .replace(/\$\(\s*(\$(?:env:)?\w+)\s*\)/gi, (_, name) => name)
    .replace(/\$env:HOMEDRIVE\/?\$env:HOMEPATH\b|%HOMEDRIVE%%HOMEPATH%|\$env:USERPROFILE\b|%USERPROFILE%|\$env:HOME\b|\$HOME\b/gi, "~")
    .replace(/\$env:SystemDrive\b|%SystemDrive%/gi, "C:")
    .replace(/\$env:(?:SystemRoot|windir)\b|%(?:SystemRoot|windir)%/gi, "C:/Windows");
}

function commandName(word) {
  if (/^\$[^/]*$/.test(word)) return ""; // "$old.Count" is a value, "$dir/tool.exe" a command
  const file = (word.split("/").filter(Boolean).pop() || "").toLowerCase();
  const bare = file.replace(/\.(?:exe|com|cmd|bat)$/, "");
  if (bare === "sc" && bare !== file) return file; // sc.exe runs services, sc writes a file
  return ALIASES.get(bare) || bare;
}

/** The ")" that closes the "(" at `from`, past quotes and inner brackets. */
function closing(s, from) {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth === 0) return i;
    else if (s[i] === "'" || s[i] === '"') {
      const end = s.indexOf(s[i], i + 1);
      if (end < 0) return s.length;
      i = end;
    }
  }
  return s.length;
}

/**
 * The commands in a line, the ones inside brackets, strings and other shells
 * included. Each one:
 *   name      in full and in small letters, "" for a value on its own
 *   args      its words, as { v, quoted, more }, `more` for one after a comma
 *   piped     something is handed to it, by the command at `from` (or -1)
 *   sets      the variable its answer goes into
 *   writesTo  the files after ">"
 *   inner     where in the list the commands in its own brackets are, and
 *             before which of its words the brackets stood
 *   bash      what it hands to Bash, which has rules of its own
 */
export function readCommands(text) {
  return fillIn(read(text, 0, new Map()));
}

function read(text, depth, known) {
  const s = plain(text);
  const out = [];
  const outer = [];
  const fresh = (piped = false) => ({ words: [], name: "", args: [], piped, from: piped ? out.length - 1 : -1, called: false, sets: null, writesTo: [], inner: [], bash: "" });
  let cmd = fresh();
  let word = null;
  let toFile = false;
  let comma = false;
  let tooDeep = 0;

  const add = (text, quoted = false) => {
    word ??= { v: "", quoted, more: comma };
    comma = false;
    word.v += text;
  };
  const endWord = () => {
    if (!word) return;
    if (toFile) cmd.writesTo.push(word.v);
    toFile = false;
    cmd.words.push(word);
    word = null;
  };
  /** Commands from another piece of text, as if in this one's brackets. */
  const within = (text, piped = false) => {
    if (depth >= SHELLS_DEEP || !text.trim()) return;
    const at = out.length;
    for (const c of read(text, depth + 1, known)) out.push({ ...c, piped: c.piped || piped, from: c.from < 0 ? -1 : c.from + at, inner: c.inner.map(([a, b, word]) => [a + at, b + at, word]) });
    cmd.inner.push([at, out.length]);
  };
  const endCommand = (piped = false) => {
    endWord();
    toFile = comma = false;
    if (!cmd.words.length && !cmd.inner.length) {
      // a line that starts with "|" goes on from the last one
      if (piped) Object.assign(cmd, { piped: true, from: out.length - 1 });
      return;
    }
    settle(cmd, out);
    const other = otherShell(cmd, out[cmd.from]);
    if (other?.bash) cmd.bash = fill(other.text, known);
    else if (other) within(fill(other.text, known), other.piped);
    if (cmd.sets) known.set(cmd.sets, piped ? null : valueOf(cmd, out, known));
    out.push(cmd);
    cmd = fresh(piped);
  };
  const open = () => {
    endWord();
    if (outer.length >= DEEPEST) {
      tooDeep++;
      return endCommand();
    }
    outer.push([cmd, out.length]);
    cmd = fresh();
  };
  const close = () => {
    endCommand();
    if (tooDeep) return void tooDeep--;
    if (!outer.length) return;
    const [before, at] = outer.pop();
    if (out.length > at) before.inner.push([at, out.length, before.words.length]);
    cmd = before;
  };

  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const next = s[i + 1];
    if (c === "'") {
      let end = i;
      do end = s.indexOf("'", end + 1);
      while (end > 0 && s[end + 1] === "'" && ++end);
      if (end < 0) end = s.length;
      add(s.slice(i + 1, end).replace(/''/g, "'"), true);
      i = end;
    } else if (c === '"') {
      add("", true);
      for (i++; i < s.length; i++) {
        if (s[i] === '"') {
          if (s[i + 1] !== '"') break;
          add(s[i++]);
        } else if (s[i] === "`") add(/[nrt0]/.test(s[++i] ?? "") ? " " : s[i] ?? "");
        else if (s[i] === "$" && s[i + 1] === "(") {
          const end = closing(s, i + 1);
          within(s.slice(i + 2, end));
          add(s.slice(i, end + 1));
          i = end;
        } else add(s[i]);
      }
    } else if (c === "@" && !word && /^@['"][ \t]*\r?\n/.test(s.slice(i, i + 40))) {
      const end = s.indexOf(`\n${next}@`, i);
      add(s.slice(s.indexOf("\n", i) + 1, end < 0 ? s.length : end), true);
      i = end < 0 ? s.length : end + 2;
    } else if ((c === "@" || c === "$") && (next === "(" || next === "{")) continue;
    else if (c === "`") add(s[++i] ?? "");
    else if (c === "#" && !word) i = (s.indexOf("\n", i) + 1 || s.length + 1) - 2;
    else if (c === "<" && next === "#") i = s.indexOf("#>", i) < 0 ? s.length : s.indexOf("#>", i) + 1;
    else if (c === ",") {
      endWord();
      comma = true;
    } else if (c === ";" || (c === "\n" && (word || !comma))) endCommand(); // a list goes on after a comma
    else if (/\s/.test(c)) endWord();
    else if (c === "|" || c === "&") {
      if (next === c) i++;
      if (c === "|") endCommand(next !== c);
      else if (cmd.words.length || word || next === c) endCommand();
      else cmd.called = true;
    } else if (c === "(" || c === "{") open();
    else if (c === ")" || c === "}") close();
    else if (c === ">") {
      if (word && !word.quoted && /^[\d*]$/.test(word.v)) word = null; // 2> and *>
      else endWord();
      if (next === ">") i++;
      const nowhere = s.slice(i + 1, i + 20).match(/^\s*(?:&\d|\$null\b|nul\b)/i);
      if (nowhere) i += nowhere[0].length;
      else toFile = true;
    } else if (c === "=" && word && !word.quoted && /^(?:\[[^\]]*\])*\$[\w:.]+\+?$/.test(word.v)) {
      word.v = word.v.replace(/\+$/, "");
      endWord();
      add("=");
      endWord();
    } else add(c);
  }
  tooDeep = 0;
  while (outer.length) close();
  endCommand();
  return out;
}

/** Works out the name, once all the words are there. */
function settle(cmd, commands) {
  const words = cmd.words;
  let i = 0;
  // "$old = Get-ChildItem" and the "$f in Get-ChildItem" of a foreach
  if (words[1] && !words[1].quoted && /^(?:=|in)$/i.test(words[1].v)) {
    if (!words[0].v.includes("$")) return; // Path = 'old' in a list of options is not a command
    cmd.sets = words[0].v.match(/\$([\w:]+)$/)?.[1].toLowerCase() ?? null;
    i = 2;
  }
  while (words[i] && !words[i].quoted && KEYWORDS.test(words[i].v)) i++;
  if (!words[i]) return;
  // A string on its own is just a string, unless "&" says to run it.
  if (!words[i].quoted || cmd.called) cmd.name = commandName(words[i].v);
  cmd.args = words.slice(i + 1);
  // Join-Path $HOME '.ssh' is a path in two pieces, and a piece can be a Join-Path itself
  if (cmd.name === "join-path") {
    const pieces = [];
    for (let at = i + 1; at <= words.length; at++) {
      for (const [, end, before] of cmd.inner) if (before === at && commands[end - 1].words.length) pieces.push(commands[end - 1].words.at(-1).v);
      if (words[at] && (words[at].quoted || !words[at].v.startsWith("-"))) pieces.push(words[at].v);
    }
    const whole = { v: pieces.join("/"), quoted: true };
    words.push(whole);
    cmd.args.push(whole);
  }
}

/** Puts in what variables are known to hold, up to a sensible length. */
function fill(text, known) {
  const full = text.replace(/\$(\w+)(?![\w:])/g, (as, name) => known.get(name.toLowerCase()) ?? as);
  return full.length <= Math.max(text.length, LONGEST_VALUE) ? full : text;
}

/**
 * What a variable holds after "$x = ...": one string, one other variable or
 * one Join-Path. Else null. "$x = Get-ChildItem" is one word too, and that is
 * a command: what it finds is not known here.
 */
function valueOf(cmd, commands, known) {
  const given = cmd.words.slice(2);
  const inside = insideOf(cmd, commands);
  const last = inside.at(-1);
  const joined = cmd.name === "join-path" ? cmd : !given.length && cmd.inner.length === 1 && last?.name === "join-path" && last.from < 0 ? last : null;
  const one = given.length === 1 && !inside.length && !cmd.called && (given[0].quoted || /^(?:[$~]|c:)/i.test(given[0].v)) ? given[0] : null;
  const word = joined ? joined.args.at(-1) : one;
  return word && word.v.length <= LONGEST_VALUE ? fill(word.v, known) : null;
}

/** Fills in the whole line. A variable that is given twice stays one: which of the two is not known here. */
function fillIn(commands) {
  const times = new Map();
  for (const c of commands) if (c.sets) times.set(c.sets, (times.get(c.sets) || 0) + 1);
  const known = new Map();
  const goesOn = new Set(commands.map((c) => c.from)); // "$x = 'a' | ..." holds what comes out at the end
  for (const [i, c] of commands.entries()) {
    for (const w of c.words) {
      const v = fill(w.v, known);
      if (v !== w.v && w.v[0] === "$") w.quoted = true; // a string that says "-WhatIf" is not the option
      w.v = v;
    }
    c.writesTo = c.writesTo.map((v) => fill(v, known));
    if (c.sets && times.get(c.sets) === 1 && !goesOn.has(i)) known.set(c.sets, valueOf(c, commands, known));
  }
  return commands;
}

/** What a command hands to another shell, as text, or null. */
function otherShell(cmd, before) {
  const words = [...cmd.args];
  const text = (list) => list.map((w) => w.v).join(" ");
  const after = (re) => {
    const at = words.findIndex((w) => re.test(w.v));
    return at < 0 ? null : text(words.slice(at + 1));
  };
  const said = before && !before.name ? text(before.words) : ""; // 'ri old -r' | iex
  const skip = (withValue) => {
    while (words[0]?.v.startsWith("-") && !words[0].quoted) words.splice(0, withValue.test(words[0].v) ? 2 : 1);
    return text(words);
  };
  switch (cmd.name) {
    case "cmd":
      return { text: `${after(/^\/+[ck]$/i) ?? ""}\n${said}` };
    case "forfiles":
      return { text: after(/^\/+c$/i) ?? "", piped: true };
    case "pwsh":
      if (words.some((w) => /^-(?:f|fi|fil|file)$/i.test(w.v))) return null;
      return { text: `${after(/^-c(?:o(?:m(?:m(?:a(?:nd?)?)?)?)?)?$/i) ?? skip(/^-(?:ex|ep|v|w|in|o|co|cu)/i)}\n${said}` };
    case "sudo":
    case "invoke-expression":
      return { text: `${skip(/^$/)}\n${said}` };
    case "bash":
    case "wsl":
      return { text: `${skip(/^(?:-d|-u|--distribution|--user|--cd)$/)}\n${said}`, bash: true };
    case "start-process":
      return { text: text(words.filter((w) => w.quoted || !w.v.startsWith("-"))) };
    default:
      return null;
  }
}

/** Is an option on? "-r" and "-Rec" are both -Recurse; "-Recurse:$false" is off. */
export function option(cmd, full) {
  return cmd.args.some((w) => {
    const m = !w.quoted && w.v.match(/^-([a-z]+)(?::(.*))?$/i);
    return m && full.startsWith(m[1].toLowerCase()) && !/^\$?(?:false|0)$/i.test(m[2] ?? "");
  });
}

/** Does it only show what it would do? Only when that is certain: "-WhatIf:$maybe" is not. */
export const rehearses = (cmd) => cmd.args.some((w) => !w.quoted && /^-(?:wh[a-z]*|wi)(?::\$?(?:true|1))?$/i.test(w.v));

const OPTION = /^-([a-z]+)(?::(.*))?$/i;
const LEAVES_OUT = /^(?:ex(?:c(?:l(?:u(?:de?)?)?)?)?|[ic]?not\w+|[ic]?ne|[ic]?replace|[ic]?split)$/i;

/** The words that say what NOT to touch: what follows -Exclude, -notlike and the like. */
export function leftOut(cmd) {
  const out = new Set();
  let on = false; // its one value, or its one list
  for (const [i, w] of cmd.words.entries()) {
    const m = !w.quoted && w.v.match(OPTION);
    if (m) on = LEAVES_OUT.test(m[1]);
    if (on && (!m || m[2])) out.add(w);
    if (!m) on = on && cmd.words[i + 1]?.more;
  }
  return out;
}

/** Is what Set-Content writes nothing at all? "'Title','','Body'" has a blank line, and is not nothing. */
export function writesNothing(cmd) {
  const parts = []; // an option with its value, or a value on its own; a list counts as one
  for (const w of cmd.args) {
    const m = !w.quoted && w.v.match(OPTION);
    const last = parts.at(-1);
    if (m) parts.push({ option: m[1].toLowerCase(), words: m[2] === undefined ? [] : [{ v: m[2] }] });
    else if (last && (w.more || (last.option && !last.words.length && !/^(?:fo|pas|n|w|c|as)/.test(last.option)))) last.words.push(w);
    else parts.push({ option: "", words: [w] });
  }
  const free = parts.filter((p) => !p.option);
  const path = parts.some((p) => /^(?:p(?:a(?:th?)?)?|l\w*)$/.test(p.option));
  const value = parts.find((p) => p.option && "value".startsWith(p.option)) || free[path ? 0 : 1];
  return !!value?.words.length && value.words.every((w) => w.v === "" || (!w.quoted && /^\$null$/i.test(w.v)));
}

/** Every command on a line of its own: its full name, then its words. */
export const asText = (commands) => commands.map((c) => (c.name ? [c.name, ...c.args.map((w) => w.v)] : c.words.map((w) => w.v)).join(" ")).join("\n");

/** The commands inside a command's own brackets. */
export const insideOf = (cmd, commands) => cmd.inner.flatMap(([a, b]) => commands.slice(a, b));

/** The commands that hand something to this one through the pipe, first one first. */
export function before(cmd, commands) {
  const all = [];
  for (let i = cmd.from; i >= 0; i = commands[i].from) all.unshift(commands[i]);
  return all;
}

/** The variables a piece of text uses, without the ones that hold no file. */
export const variables = (text) => [...text.matchAll(/[$@](\w+)(?!\w*:)/g)].map((m) => m[1].toLowerCase()).filter((v) => !/^(?:true|false|null|pwd|profile|env)$/.test(v));
