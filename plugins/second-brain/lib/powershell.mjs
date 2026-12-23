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
    "get-childitem": "gci ls dir",
    "foreach-object": "% foreach",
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
  const file = word.replace(/\/+$/, "").split("/").pop().toLowerCase();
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
 * included. Each one: `name` in full and in small letters, `args` as
 * { v, quoted }, `piped` when something is handed to it, `sets` when its
 * answer goes into a variable, `writesTo` for "> file", and `inner`, which
 * says where in the list the commands in its own brackets are.
 */
export function readCommands(text, depth = 0) {
  const s = plain(text);
  const out = [];
  const outer = [];
  const fresh = (piped = false) => ({ words: [], name: "", args: [], piped, called: false, sets: null, writesTo: [], inner: [] });
  let cmd = fresh();
  let word = null;
  let toFile = false;
  let tooDeep = 0;

  const add = (text, quoted = false) => {
    word ??= { v: "", quoted };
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
    const from = out.length;
    for (const c of readCommands(text, depth + 1)) out.push({ ...c, piped: c.piped || piped, inner: c.inner.map(([a, b]) => [a + from, b + from]) });
    cmd.inner.push([from, out.length]);
  };
  const endCommand = (piped = false) => {
    endWord();
    toFile = false;
    if (!cmd.words.length && !cmd.inner.length) {
      if (piped) cmd.piped = true; // a line that starts with "|" goes on from the last
      return;
    }
    settle(cmd);
    const other = otherShell(cmd, cmd.piped ? out.at(-1) : null);
    if (other) within(other.text, other.piped);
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
    const [before, from] = outer.pop();
    if (out.length > from) before.inner.push([from, out.length]);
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
    else if (c === "\n" || c === ";") endCommand();
    else if (/\s/.test(c) || c === ",") endWord();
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
function settle(cmd) {
  const words = cmd.words;
  let i = 0;
  // "$old = Get-ChildItem" and the "$f in Get-ChildItem" of a foreach
  if (words[1] && !words[1].quoted && /^(?:=|in)$/i.test(words[1].v)) {
    cmd.sets = words[0].v.match(/\$([\w:]+)$/)?.[1].toLowerCase() ?? null;
    if (!words[0].v.includes("$")) return; // Path = 'old' in a list of options is not a command
    i = 2;
  }
  while (words[i] && !words[i].quoted && KEYWORDS.test(words[i].v)) i++;
  if (!words[i]) return;
  // A string on its own is just a string, unless "&" says to run it.
  if (!words[i].quoted || cmd.called) cmd.name = commandName(words[i].v);
  cmd.args = words.slice(i + 1);
  // Join-Path $HOME '.ssh' is a path in two pieces
  if (cmd.name === "join-path") {
    const whole = { v: cmd.args.filter((w) => w.quoted || !w.v.startsWith("-")).map((w) => w.v).join("/"), quoted: true };
    words.push(whole);
    cmd.args.push(whole);
  }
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
    case "bash":
    case "sudo":
    case "wsl":
      return { text: `${skip(/^(?:-d|-u|--distribution|--user|--cd)$/)}\n${said}` };
    case "invoke-expression":
      return { text: `${skip(/^$/)}\n${said}` };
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
    return m && (full.startsWith(m[1].toLowerCase()) || (full === "whatif" && /^wi$/i.test(m[1]))) && !/^\$?(?:false|0)$/i.test(m[2] ?? "");
  });
}

/** Every command on a line of its own: its full name, then its words. */
export const asText = (commands) => commands.map((c) => (c.name ? [c.name, ...c.args.map((w) => w.v)] : c.words.map((w) => w.v)).join(" ")).join("\n");

/** The commands inside a command's own brackets. */
export const insideOf = (cmd, commands) => cmd.inner.flatMap(([a, b]) => commands.slice(a, b));

/** The variables a piece of text uses, without the ones that hold no file. */
export const variables = (text) => [...text.matchAll(/[$@](\w+)(?!\w*:)/g)].map((m) => m[1].toLowerCase()).filter((v) => !/^(?:true|false|null|pwd|profile|env)$/.test(v));
