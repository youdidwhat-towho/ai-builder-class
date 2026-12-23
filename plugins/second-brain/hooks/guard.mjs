#!/usr/bin/env node
// Damage control. One guard for every tool that can reach a file.
//
// Claude Code is careful most of the time. This is for the other times: the
// rm -rf that was meant for a scratch folder, the .env that gets cat'ed into
// a transcript, the shell startup file that gets rewritten. A rule in
// CLAUDE.md is guidance. A hook is a wall.
//
// Runs on two events, and reads which one from the payload:
//
//   PreToolUse   Bash: dangerous command patterns, protected paths named in
//                      the command, changes to read-only paths, deletion of
//                      no-delete paths.
//                PowerShell: the same, in PowerShell's own words. On Windows
//                      it is the first shell, and without Git Bash the only one.
//                Edit, Write, MultiEdit, NotebookEdit: the file must not be
//                      zero-access or read-only.
//                Read, Grep, Glob: the file or folder must not be zero-access.
//                      Read-only means exactly that, so those stay readable.
//   PostToolUse  Bash, PowerShell, Read: scan the output for something that
//                      looks like a credential and say so. Observes only,
//                      never blocks.
//
// Three verdicts. Allow is exit 0 with nothing printed. Ask prints the
// hookSpecificOutput JSON Claude Code reads for a confirmation prompt. Block
// is exit 2 with the reason on stderr, which Claude sees and can act on.
//
// For PowerShell, hooks.json starts this script with "args", without a shell
// in between. The other way, a PC without Git Bash starts a whole PowerShell
// for it on every command, and there Claude Code takes a guard that crashed
// for a refusal, and before 2.1.309 took a refusal for a crash.
//
// Patterns live in guard-patterns.json beside this file. A person can add
// their own in ~/.claude/second-brain-guard.json with the same keys; those
// are merged on top, never replacing the base. That is where an industry
// layer puts its credential files.
//
// Every guard here shares ONE path matcher. The original was four Python
// scripts, and a hole opened the day one of them matched differently from
// the other three. One matcher, one definition of "protected".
//
// Node, not Python, for the same reason as the rest of the kit: it has to
// run on a Windows machine that has never seen python3. Any internal error
// fails open. A broken guard must not wedge a session.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { asText, before, insideOf, leftOut, option, plain, readCommands, rehearses, variables, writesNothing } from "../lib/powershell.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = path.join(HERE, "guard-patterns.json");
const USER = path.join(os.homedir(), ".claude", "second-brain-guard.json");

const PATH_KEYS = ["zeroAccessPaths", "readOnlyPaths", "noDeletePaths"];

/* ---------- patterns ---------- */

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function loadPatterns(baseFile = BASE, userFile = USER) {
  const base = readJson(baseFile) || {};
  const user = readJson(userFile) || {};
  const out = {
    bashToolPatterns: [...(base.bashToolPatterns || []), ...(user.bashToolPatterns || [])],
  };
  for (const k of PATH_KEYS) out[k] = [...(base[k] || []), ...(user[k] || [])];
  return out;
}

/* ---------- paths ---------- */

const home = () => os.homedir().replace(/\\/g, "/");

/** ~ and $HOME to the real home, backslashes to slashes. */
export function expand(p) {
  let s = String(p || "").replace(/\\/g, "/");
  if (s === "~" || s.startsWith("~/")) s = home() + s.slice(1);
  s = s.replace(/\$HOME\b|\$\{HOME\}|%USERPROFILE%/g, home());
  return s;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Does a file path hit a protected pattern?
 *   folders  ("~/.ssh/", "reference/credentials/")  the path contains them
 *   globs    ("*.pem")                               any single segment matches
 *   names    (".env", "id_rsa")                      a segment equals it
 * Segment-aware on purpose. "lender-credentials.md" is not "credentials.json",
 * and "process.environment" is not ".env".
 */
export function pathHits(filePath, patterns) {
  const fp = expand(filePath);
  const lower = fp.toLowerCase();
  const segments = fp.split("/").filter(Boolean);
  for (const raw of patterns) {
    const pat = String(raw);
    const ex = expand(pat);
    if (pat.includes("*")) {
      if (pat.includes("/")) {
        // a globbed folder, like "~/.config/gws-*/"
        const re = new RegExp(escapeRe(ex.replace(/\/$/, "")).replace(/\\\*/g, "[^/]*") + "(?:/|$)", "i");
        if (re.test(fp)) return pat;
      } else {
        const re = new RegExp("^" + escapeRe(pat).replace(/\\\*/g, "[^/]*") + "$", "i");
        if (segments.some((s) => re.test(s))) return pat;
      }
    } else if (pat.endsWith("/") || pat.replace(/^\/+|\/+$/g, "").includes("/")) {
      const needle = ex.replace(/\/$/, "").toLowerCase();
      const bare = pat.replace(/\/$/, "").toLowerCase();
      if (lower.includes(needle) || lower.includes(bare)) return pat;
      // "~/.ssh/" must also catch somebody else's home, and a Windows one:
      // the folder name under any home, as its own segment run.
      if (bare.startsWith("~/")) {
        const tail = "/" + bare.slice(2) + "/";
        if ((lower + "/").includes(tail)) return pat;
      }
    } else if (segments.some((s) => s.toLowerCase() === pat.toLowerCase())) {
      return pat;
    }
  }
  return null;
}

/**
 * Does a shell command NAME a protected path? Token-bounded: ".env" matches
 * "cat .env" and "cat foo/.env" but not ".envrc" or "process.environment".
 */
export function commandNames(command, patterns) {
  const LEFT = "(?:^|[\\s\"'=(:/])";
  for (const raw of patterns) {
    const pat = String(raw);
    for (const cand of new Set([pat, expand(pat)])) {
      const esc = escapeRe(cand.replace(/\/$/, "")).replace(/\\\*/g, "[^\\s\"']*");
      const right = "(?=$|[\\s\"'):;,/])";
      try {
        if (new RegExp(LEFT + esc + right, "i").test(command)) return pat;
      } catch {
        /* skip a bad pattern */
      }
    }
  }
  return null;
}

/* ---------- verdicts ---------- */

/** The dangerous command patterns. One that names a shell counts only there. */
function matchPatterns(command, shell, cfg) {
  // A block anywhere beats an ask anywhere. "rm -rf /" matches the ask-tier
  // "rm -rf <anything>" first in the list; it must still be a block.
  let ask = null;
  for (const item of cfg.bashToolPatterns) {
    try {
      if (item.shell && String(item.shell).toLowerCase() !== shell.toLowerCase()) continue;
      if (new RegExp(item.pattern, "i").test(command)) {
        const reason = item.reason || "matched a blocked pattern";
        if (!item.ask) return { verdict: "block", reason };
        ask = ask || { verdict: "ask", reason };
      }
    } catch {
      /* skip a bad pattern */
    }
  }
  return ask;
}

export function checkBash(rawCommand, cfg) {
  const command = String(rawCommand).replace(/\\/g, "/"); // Windows paths, so ".git/" still matches C:\x\.git
  const found = matchPatterns(command, "Bash", cfg);
  if (found?.verdict === "block") return found;

  let hit = commandNames(command, cfg.zeroAccessPaths);
  if (hit) return { verdict: "block", reason: `Access to protected path blocked: ${hit}` };

  // Verbs are word-bounded commands, not substrings ("form " is not "rm ").
  // A redirect to /dev/null is read-only noise.
  const modifies = /(?:^|[;&|`$(\s])(?:rm|mv|tee|chmod|chown|Remove-Item|Set-Content|Add-Content|Out-File)\s|>>?(?!\s*\/dev\/null)|\bsed\s+-i/i;
  if (modifies.test(command)) {
    hit = commandNames(command, cfg.readOnlyPaths);
    if (hit) return { verdict: "block", reason: `Modification of read-only path blocked: ${hit}` };
  }

  const deletes = /(?:^|[;&|`$(\s])(?:rm|rmdir|unlink|del|rd|Remove-Item)\s/i;
  if (deletes.test(command)) {
    hit = commandNames(command, cfg.noDeletePaths);
    if (hit) return { verdict: "block", reason: `Deletion of protected path blocked: ${hit}` };
  }

  return found || { verdict: "allow" };
}

/* ---------- PowerShell ---------- */

const ERASES_A_DRIVE = new Set(
  "format-volume clear-disk remove-partition initialize-disk reset-physicaldisk remove-virtualdisk remove-storagepool diskpart".split(" ")
);
const WRITES = new Set(
  (
    "set-content add-content clear-content out-file tee-object new-item set-item clear-item set-itemproperty move-item " +
    "rename-item remove-item set-acl icacls cacls takeown attrib chmod chown export-csv export-clixml"
  ).split(" ")
);
// These act on the files that come in through the pipe. The other writers take text from it.
const TAKES_FILES = new Set("remove-item move-item rename-item clear-item set-itemproperty set-acl".split(" "));
const DOTNET_WRITE = /\[(?:System\.)?IO\.(?:File|FileInfo|FileStream|StreamWriter)\]::(?:WriteAll|AppendAll|AppendText|Create|Open|Move|Copy|Replace|Set|Delete|new)/i;
// The second thing in the brackets is nothing: WriteAllText("a.md", ""), and not WriteAllText("a.md", $text.Replace("x", ""))
const DOTNET_EMPTY = /::WriteAll(?:Text|Lines|Bytes)\(\s*(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)|[^,"'()\n]+)\s*,\s*(?:""|''|\$null|\[string\]::Empty|@\(\))\s*[,)]/i;
// [IO.File]::Delete(...), $file.Delete(), (Get-Item x).Delete()
const DOTNET_DELETE = /(?:\$(\w+)|(\])|[)\w])(?:::|\.)Delete(?:File|Folder|Directory)?\(([^;\n]{0,400})/gi;

// What "~/.zshrc" and "/etc/" are on a Mac: the file PowerShell runs when it
// opens, and the folder that says where web addresses go.
const POWERSHELL_READ_ONLY = ["$PROFILE", "$PROFILE.*", "*_profile.ps1", "*PowerShell/profile.ps1", "C:/Windows/System32/drivers/etc/"];

const LOOKS_UP = /^(?:get-childitem\b|(?:get-item|resolve-path)\b.*[*?])/m;
const NAMES = /^(?:|get-item|resolve-path|join-path|split-path|write-output|get-date|get-location)$/; // "" is a value: 'a.txt'
const PICKS = /^(?:where|select|sort)-object$/;

const MANY = "a list of files handed to a delete removes many files silently. Name the files instead, or add -WhatIf to only show them";
const EMPTIES = "this empties a file. For a new, empty file use New-Item";

/** The text in the brackets that close at `end`: "gci *.md" of "(gci *.md).Delete()". */
function bracketed(line, end) {
  let depth = 0;
  for (let i = end; i >= 0; i--) {
    if (line[i] === ")") depth++;
    else if (line[i] === "(" && --depth === 0) return line.slice(i + 1, end);
  }
  return line.slice(0, end);
}

/** A whole drive, a whole home, or Windows itself. A leading slash is the root, as in Bash. */
function isRoot(target) {
  if (!target) return false;
  let p = target.toLowerCase().replace(/\/(?:\*(?:\.\*)?|\.)$/, "/");
  while (p.endsWith("/")) p = p.slice(0, -1);
  return (
    /^(?:|~|[a-z]:|\/[^/].*|\/\/[^/]+(?:\/[^/]+)?)$/.test(p) ||
    /^[a-z]:\/(?:users(?:\/[^/]+)?|windows|programdata|program files(?: \(x86\))?)$/.test(p) ||
    p === home().toLowerCase()
  );
}

/**
 * The same walls as checkBash, around the commands PowerShell would run. A
 * delete or a change is judged by what it can reach and not by every word in
 * the line: "Remove-Item draft.md; Get-Content README.md" is two ordinary things.
 */
export function checkPowerShell(rawCommand, cfg) {
  const line = plain(rawCommand);
  const commands = readCommands(rawCommand);
  const read = asText(commands);
  const block = (reason) => ({ verdict: "block", reason });
  let ask = null;

  // 1. The command patterns: git, databases, cloud services, disks. One
  // command at a time, so "git push; '{0}' -f $x" is not a push with -f.
  for (const text of [read, ...line.split(/[;|&\n]+/)]) {
    const found = matchPatterns(text, "PowerShell", cfg);
    if (found?.verdict === "block") return found;
    ask = ask || found;
  }
  if (/\/\/[.?]\/PhysicalDrive\d/i.test(line)) return block("writing straight to a disk device");
  for (const c of commands) {
    const found = c.bash && checkBash(c.bash, cfg); // bash -c, wsl: Bash's own rules
    if (found && found.verdict === "block") return found;
    if (found && found.verdict === "ask") ask = ask || found;
  }

  // 2. Key files, named anywhere, in any way PowerShell can write a path.
  let hit = commandNames(line, cfg.zeroAccessPaths) || commandNames(read, cfg.zeroAccessPaths);
  const seen = new Set();
  const kept = new Map(); // each command without what it leaves out: -Exclude '*.lock'
  for (const c of commands) {
    const out = leftOut(c);
    const without = (words) => (out.size ? words.filter((w) => !out.has(w)) : words);
    kept.set(c, { ...c, words: without(c.words), args: without(c.args) });
    for (const w of c.words) {
      if (hit) break;
      const file = /^(?:[a-z]:|[/~$])/i.test(w.v) ? w.v : `./${w.v}`;
      if (seen.has(file)) continue;
      // ".*" is every hidden file when it is read, and often just a pattern elsewhere
      const star = !out.has(w) && (c.name === "get-content" ? /\/\.[^/]*\*[^/]*$/ : /\/\.\w[^/]*\*[^/]*$/).test(file);
      if (!out.has(w)) seen.add(file);
      hit = pathHits(file, cfg.zeroAccessPaths) || (star && globReaches(file, cfg.zeroAccessPaths));
    }
  }
  if (hit) return block(`Access to protected path blocked: ${hit}`);

  // 3. What each command deletes or changes.
  const text = (c) => asText([c, ...insideOf(c, commands)].map((x) => kept.get(x)));
  /** The same for a whole pipeline, without the parts that only pick or sort: they add no files. */
  const files = (stages) => {
    const all = stages.flatMap((c) => [c, ...insideOf(c, commands)]);
    const picks = new Set(all.filter((c) => PICKS.test(c.name)).flatMap((c) => [c, ...insideOf(c, commands)]));
    return all.filter((c) => !picks.has(c)).map((c) => kept.get(c));
  };
  const next = new Map(commands.filter((c) => c.from >= 0).map((c) => [commands[c.from], c]));
  const onward = (c) => {
    const all = [];
    for (let x = c; x; x = next.get(x)) all.push(x);
    return all;
  };
  const setters = (name) => commands.filter((c) => c.sets === name);
  const moves = commands.filter((c) => /^(?:set|push)-location$/.test(c.name)).map(text);
  /** All that a piece of a line can point at: itself, what its variables were given, the folder it runs in. */
  const reach = (from) => {
    const all = [from, ...moves];
    const done = new Set();
    for (const todo = variables(from); todo.length; ) {
      const name = todo.pop();
      if (done.has(name)) continue;
      done.add(name);
      const given = setters(name).map((c) => asText(files(onward(c))));
      if (!given.length) return `${all.join("\n")}\n${read}`; // the line does not say, so take all of it, as in Bash
      all.push(...given);
      todo.push(...given.flatMap(variables));
    }
    return all.join("\n");
  };
  // Variables that hold a list of files, "$_" first.
  const lists = new Set(["_", "psitem", "input"]);
  const isList = (t) => LOOKS_UP.test(t) || variables(t).some((v) => lists.has(v));
  for (let n = 0; n !== lists.size; ) {
    n = lists.size;
    for (const c of commands) if (c.sets && !lists.has(c.sets) && (isList(asText(files([c]))) || LOOKS_UP.test(asText(files(onward(c)))))) lists.add(c.sets);
  }
  /** Is this files somebody named? 'a.txt', Get-Item a.txt, or a variable that was given just that. */
  const named = (stages, known = new Set()) => {
    const all = files(stages);
    const t = asText(all);
    return (
      all.length > 0 &&
      all.every((c) => NAMES.test(c.name)) &&
      !/[*?]/.test(t) &&
      variables(t).every((v) => {
        if (lists.has(v)) return false;
        if (known.has(v)) return true;
        known.add(v);
        const given = setters(v);
        return given.length > 0 && given.every((c) => named(onward(c), known));
      })
    );
  };
  // Through the pipe comes a list, unless it is files somebody named.
  const givenList = (c) => !named(before(c, commands));
  const withGiven = (c) => asText(files([c, ...before(c, commands)]));
  const THIS_ONE = /\$(?:_|psitem)(?!\w)/gi;
  /** The files behind "$_" when the loop around a command goes over named ones, else null. */
  const behind = (c) => {
    if (text(c).search(THIS_ONE) < 0) return null;
    const loop = commands.find((f) => f.name === "foreach-object" && f.piped && insideOf(f, commands).includes(c));
    return loop && !givenList(loop) ? asText(files(before(loop, commands))) : null;
  };

  const deletes = [];
  const changes = [];
  for (const c of commands) {
    if (rehearses(c)) continue;
    const says = (re) => c.args.some((w) => re.test(w.v));
    if (ERASES_A_DRIVE.has(c.name) || (c.name === "format" && says(/^[a-z]:\/?$/i))) return block(`${c.name} wipes a drive`);
    if (/^sdelete(?:64)?$/.test(c.name)) return block("sdelete destroys file contents permanently");
    if (c.name === "clear-content") return block(EMPTIES);
    if (c.name === "set-content" && writesNothing(c)) return block(EMPTIES);
    if (c.name === "foreach-object" && c.piped && says(/^Delete$/i)) {
      deletes.push({ from: withGiven(c), many: givenList(c), targets: [] });
      changes.push(withGiven(c));
    }
    if (c.name === "remove-item") {
      if (says(/^\/+s$/i)) return block("del /s and rd /s delete everything in a folder, all the way down");
      const these = behind(c);
      const from = these === null ? withGiven(c) : `${text(c).replace(THIS_ONE, "")}\n${these}`;
      deletes.push({
        from,
        many: c.piped ? givenList(c) : isList(these === null ? asText(files([c])) : from),
        // "@how" hands over options from elsewhere, and "-rf" is a habit from Bash
        folders: option(c, "recurse") || says(/^(?:@\w|-rf$|-fr$)/i),
        force: option(c, "force"),
        targets: [c, ...before(c, commands)].flatMap((x) => x.words.map((w) => (w.quoted ? w.v : w.v.replace(/^-\w+:?/, "")))),
      });
    }
    if (c.name === "git" && /^rm$/i.test(c.args[0]?.v)) deletes.push({ from: text(c), folders: says(/^(?:-[a-z]*[rf][a-z]*|--force)$/i) && !says(/^--cached$/), targets: [] });
    if (WRITES.has(c.name) && (c.name !== "attrib" || says(/^[+-][rahs]$/i))) changes.push(TAKES_FILES.has(c.name) ? withGiven(c) : text(c));
    if (c.writesTo.length) changes.push(c.writesTo.join(" "));
  }
  for (const m of line.matchAll(DOTNET_DELETE)) {
    const [, variable, isStatic, given] = m;
    const from = isStatic ? given : variable ? `$${variable}` : asText(readCommands(line[m.index] === ")" ? bracketed(line, m.index) : line));
    deletes.push({
      from,
      many: isList(from),
      folders: /\$true|,\s*1\b|recurs|AllContents/i.test(given),
      targets: [given.match(/^\s*(['"]?)([^'",)]*)\1/)[2].trim()],
    });
  }
  if (DOTNET_EMPTY.test(line)) return block(EMPTIES);
  if (DOTNET_WRITE.test(line)) changes.push(line);

  for (const d of deletes) {
    if (d.many) return block(MANY);
    if (d.folders && d.targets.some(isRoot)) return block("this deletes a whole drive or a whole home folder");
    hit = commandNames(reach(d.from), cfg.noDeletePaths);
    if (hit) return block(`Deletion of protected path blocked: ${hit}`);
    if (d.folders || d.force) ask = ask || { verdict: "ask", reason: "a delete with -Recurse or -Force can remove whole folders" };
  }
  for (const from of changes) {
    hit = commandNames(reach(from), [...cfg.readOnlyPaths, ...POWERSHELL_READ_ONLY]);
    if (hit) return block(`Modification of read-only path blocked: ${hit}`);
  }
  return ask || { verdict: "allow" };
}

export function checkWrite(filePath, cfg) {
  let hit = pathHits(filePath, cfg.zeroAccessPaths);
  if (hit) return { verdict: "block", reason: `Cannot edit a protected file matching: ${hit}` };
  hit = pathHits(filePath, cfg.readOnlyPaths);
  if (hit) return { verdict: "block", reason: `Cannot edit a read-only file matching: ${hit}` };
  return { verdict: "allow" };
}

/** Could a search glob like ".env*" or "**\/*.pem" land on a protected name? `start` is the folder it looks in. */
function globReaches(glob, patterns, start = "") {
  const full = expand(glob);
  const way = full.split("/");
  const last = way.pop() || "";
  if (!last.includes("*") && !last.startsWith(".")) return null;
  const landsOn = (part) => {
    const re = new RegExp("^" + escapeRe(part).replace(/(?:\\\*)+/g, ".*") + "$", "i");
    for (const pat of patterns) {
      const name = String(pat).replace(/\/$/, "").split("/").pop().replace(/\*/g, "");
      if (name && re.test(name)) return pat;
    }
    return null;
  };
  if (!/^\*+$/.test(last)) return landsOn(last);
  // Only stars is everything in that folder. "daily/*" is how a plain file
  // search looks, not a reach for a key. It is one when the way there could go
  // through a protected folder ("**\/.s*\/*") or starts above one ("~/**").
  for (const part of way.flatMap((p) => p.split(/[{},]/))) {
    const hit = !/^\**$/.test(part) && landsOn(part);
    if (hit) return hit;
  }
  const place = (p) => p.toLowerCase().replace(/^[a-z]:(?=\/)/, ""); // "/" is also the top of C:
  const from = full.split(/[*?{[]/)[0];
  const tops = [from, start && path.posix.normalize(inFolder(start, from || "./"))].filter(Boolean).map(place);
  return patterns.find((pat) => tops.some((top) => place(expand(pat)).startsWith(top))) || null;
}

/** A path as seen from a folder. */
const inFolder = (folder, p) => (/^(?:[a-z]:)?\//i.test(p) ? p : `${folder.replace(/\/$/, "")}/${p}`);

export function checkRead(toolName, input, cfg, cwd = "") {
  const here = expand(cwd);
  const start = input.path ? inFolder(here, expand(input.path)) : here;
  const targets = toolName === "Read" ? [input.file_path] : [input.path];
  const globs = [];
  if (toolName !== "Read") {
    for (const k of ["glob", "pattern"]) {
      const v = input[k];
      if (!v) continue;
      if (String(v).includes("/") || String(v).startsWith(".")) targets.push(v);
      globs.push(v);
    }
  }
  for (const t of targets) {
    if (!t) continue;
    const hit = pathHits(t, cfg.zeroAccessPaths) || (globs.includes(t) && globReaches(t, cfg.zeroAccessPaths, start));
    if (hit)
      return {
        verdict: "block",
        reason:
          `${toolName} of a protected path matching: ${hit}\n` +
          "Zero-access paths are unreadable by design. If you need to know whether a value is present, test for it without printing it.",
      };
  }
  return { verdict: "allow" };
}

/* ---------- secrets in output ---------- */

const SECRETS = [
  [/sk-ant-[A-Za-z0-9\-_]{20,}/, "Anthropic API key", "console.anthropic.com/settings/keys"],
  [/sk-[A-Za-z0-9]{48,}/, "OpenAI API key", "platform.openai.com/api-keys"],
  [/gh[pousr]_[A-Za-z0-9]{36,}/, "GitHub token", "github.com/settings/tokens"],
  [/AKIA[A-Z0-9]{16}/, "AWS access key", "console.aws.amazon.com/iam"],
  [/-----BEGIN (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/, "Private key", "generate a new key pair"],
  [/xox[baprs]-[A-Za-z0-9\-]{10,}/, "Slack token", "api.slack.com/apps"],
  [/ya29\.[A-Za-z0-9\-_]{30,}/, "Google access token", "revoke at myaccount.google.com/permissions"],
  [/AIza[A-Za-z0-9\-_]{35}/, "Google API key", "console.cloud.google.com/apis/credentials"],
  [/Bearer\s+[A-Za-z0-9\-_.]{20,}/, "Bearer token", "rotate at the issuing service"],
  [/(?:api[_-]?key|password|secret)['"]?\s*[:=]\s*['"][^'"\s]{12,}['"]/i, "Hardcoded credential", "change it and move it to a secrets file"],
];

export function scanSecrets(text) {
  return SECRETS.filter(([re]) => re.test(text)).map(([, name, fix]) => ({ name, fix }));
}

function outputText(payload) {
  const r = payload.tool_response ?? payload.tool_output ?? "";
  if (typeof r === "string") return r;
  if (r && typeof r === "object") {
    return [r.stdout, r.stderr, r.content, r.output, r.file?.content].filter((x) => typeof x === "string").join("\n");
  }
  return "";
}

/* ---------- main ---------- */

export function decide(payload, cfg) {
  const event = payload.hook_event_name || (payload.tool_response !== undefined ? "PostToolUse" : "PreToolUse");
  const tool = payload.tool_name || "";
  const input = payload.tool_input || {};

  if (event === "PostToolUse") {
    if (!["Bash", "PowerShell", "Read"].includes(tool)) return { verdict: "allow" };
    const found = scanSecrets(outputText(payload));
    if (!found.length) return { verdict: "allow" };
    return {
      verdict: "warn",
      reason:
        "Possible credential in that output: " +
        found.map((f) => `${f.name} (${f.fix})`).join("; ") +
        ". Do not repeat it in your reply, and treat it as exposed."
    };
  }

  if (tool === "Bash") return checkBash(String(input.command || ""), cfg);
  if (tool === "PowerShell") return checkPowerShell(String(input.command || ""), cfg);
  if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(tool))
    return checkWrite(String(input.file_path || input.notebook_path || ""), cfg);
  if (["Read", "Grep", "Glob"].includes(tool)) return checkRead(tool, input, cfg, payload.cwd);
  return { verdict: "allow" };
}

function main() {
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch {
    return; // fail open
  }
  const r = decide(payload, loadPatterns());
  if (r.verdict === "allow") return;
  if (r.verdict === "warn") {
    process.stderr.write(`GUARD: ${r.reason}\n`);
    return;
  }
  if (r.verdict === "ask") {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "ask",
          permissionDecisionReason: r.reason,
        },
      }) + "\n"
    );
    return;
  }
  process.stderr.write(`BLOCKED: ${r.reason}\n`);
  process.exitCode = 2;
}

// Only run when executed directly. Importing (tests, /doctor) must never judge anything.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch {
    // fail open
  }
}
