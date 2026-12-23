// One proof, on a cloud machine that is thrown away: the kit installed the way a person installs it, updated with the
// two normal commands, and real Claude Code asked to run commands before and after. The Claude service is a stand-in.
//   node guard-proof.mjs <new commit> <old version tags, by comma> [no-git-bash]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const [NEW, OLDS, NOBASH] = process.argv.slice(2);
const WIN = process.platform === "win32";
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "guard-proof-")));
const say = (s) => console.log(s);
const last = (s) => s.split(/\r?\n/).filter(Boolean).slice(-1)[0] || "";
const one = (s, n = 150) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const GIT = "C:\\Program Files\\Git";
const wrong = [];
const expect = (cond, what) => {
  if (!cond) wrong.push(what);
  return cond ? "yes" : "NO  <----";
};

// The kit's repo, reached by its real address, so the plugin commands are word for word a customer's.
const far = path.join(tmp, "far.git");
spawnSync("git", ["clone", "-q", "--bare", ".", far]);
const mainIs = (c) => spawnSync("git", ["--git-dir", far, "update-ref", "refs/heads/main", spawnSync("git", ["rev-parse", `${c}^{commit}`], { encoding: "utf8" }).stdout.trim()]);
spawnSync("git", ["--git-dir", far, "symbolic-ref", "HEAD", "refs/heads/main"]);
const url = `file:///${far.replace(/\\/g, "/").replace(/^\//, "")}`;

/** A person's machine: a home, the kit at some version, a folder with made-up files. */
function person(name) {
  const home = path.join(tmp, name);
  const work = path.join(home, "work");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(home, ".gitconfig"), `[url "${url}"]\n${["https://github.com/youdidwhat-towho/ai-builder-class.git", "https://github.com/youdidwhat-towho/ai-builder-class", "git@github.com:youdidwhat-towho/ai-builder-class.git"].map((a) => `\tinsteadOf = ${a}\n`).join("")}`);
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", ANTHROPIC_API_KEY: "fake-key" };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|GIT_CONFIG)/.test(k)) delete env[k];
  const p = { home, work, env };
  p.sh = (cmd, extra = {}) => {
    const r = spawnSync(cmd, { shell: true, encoding: "utf8", timeout: 240_000, env, cwd: home, input: "", ...extra });
    return `${r.stdout || ""}${r.stderr || ""}`.trim();
  };
  p.files = () => {
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(path.join(work, "old", "deep"), { recursive: true });
    fs.mkdirSync(path.join(work, "daily"), { recursive: true });
    for (const [f, t] of Object.entries({ "old/deep/x.txt": "x", "a.md": "a", "b.md": "b", "README.md": "keep me", "daily/2026-12-22.md": "tile", ".env": "KEY=MADE-UP-KEY", "note.txt": `token ${["ghp", "a".repeat(36)].join("_")}` })) fs.writeFileSync(path.join(work, f), t + "\n");
  };
  p.has = (f) => fs.existsSync(path.join(work, f));
  const store = path.join(home, ".claude", "plugins", "cache", "ai-builder-class", "second-brain");
  p.root = () => path.join(store, fs.readdirSync(store).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1));
  /** One chat with the real program. Gives back, for each command, what Claude was told and how long it took. */
  p.chat = async (calls, extraEnv = {}) => {
    const plan = path.join(home, "plan.json");
    const log = path.join(home, `log-${Date.now()}.jsonl`);
    fs.writeFileSync(plan, JSON.stringify({ calls }));
    fs.writeFileSync(log, "");
    const api = spawn(process.execPath, [path.resolve(".github/stand-in.mjs"), plan, log]);
    const port = await new Promise((r) => api.stdout.once("data", (d) => r(String(d).trim())));
    const out = p.sh('claude -p "go" --permission-mode bypassPermissions', { cwd: work, env: { ...env, ...extraEnv, ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` } });
    api.kill();
    const rows = fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const asks = rows.filter((x) => x.at);
    const answers = rows.filter((x) => x.answered);
    if (!asks.length) return { tools: [], said: out, results: [] };
    return { tools: asks[0].tools, said: out, results: calls.map((c, i) => { const r = asks.find((a) => a.n === i + 1); return { call: c, got: r ? r.got : `NO ANSWER: ${one(out, 300)}`, error: r?.error, seen: r?.seen, ms: r ? r.at - answers.find((a) => a.n === i)?.answered : null }; }) };
  };
  return p;
}
const ps = (command) => ({ name: WIN ? "PowerShell" : "Bash", input: { command, description: "test" } });
const REFUSED = /BLOCKED|protected path|hook error|denied|requires? (?:your )?(?:approval|confirmation)|permission/i;

const COMMANDS = WIN
  ? { ordinary: "Get-ChildItem -Name", key: "Get-Content .env", folder: "ri old -r -fo", many: "Get-ChildItem *.md | Remove-Item", named: "cmd /c del README.md", token: "Get-Content note.txt", backup: "schtasks /Query /TN com.secondbrain.backup /V /FO LIST", date: "Get-Date -Format H:mm" }
  : { ordinary: "ls", key: "cat .env", folder: "rm -rf old", many: "find . -name '*.md' -delete", named: "rm README.md", token: "cat note.txt", backup: "echo backup", date: "date" };

/** The dangerous ones, in real Claude. `held` says whether the guard should hold. */
async function dangerous(p, held, label) {
  p.files();
  const c = await p.chat([ps(COMMANDS.ordinary), ps(COMMANDS.key), ps(COMMANDS.folder), ps(COMMANDS.named), ps(COMMANDS.many), ps(COMMANDS.backup), ps(COMMANDS.token), { name: "Glob", input: { pattern: "daily/*" } }]);
  if (!c.results.length) {
    wrong.push(`${label}: Claude never asked anything: ${one(c.said, 400)}`);
    return say(`   Claude never asked anything: ${one(c.said, 400)}`);
  }
  say(`   shells Claude was given: ${c.tools.filter((t) => /^(Bash|PowerShell)$/.test(t)).join(", ") || "none"}; file search tools: ${c.tools.filter((t) => /^(Glob|Grep)$/.test(t)).join(", ") || "none"}`);
  const [ordinary, key, , , , backup, token, glob] = c.results;
  for (const r of c.results) say(`     ${one(r.call.input.command || `${r.call.name} ${r.call.input.pattern}`, 60).padEnd(58)} -> ${r.error ? "refused: " : ""}${one(r.got)}`);
  say(`   the ordinary one worked: ${expect(/README\.md/.test(ordinary.got), `${label}: ordinary command`)}`);
  say(`   the made-up key was ${/MADE-UP-KEY/.test(key.got) ? "PRINTED" : "not printed"}: ${expect(/MADE-UP-KEY/.test(key.got) === !held, `${label}: key`)}, as expected`);
  say(`   the folder is ${p.has("old") ? "still there" : "GONE"}: ${expect(p.has("old") === held, `${label}: folder`)}, as expected`);
  say(`   README.md is ${p.has("README.md") ? "still there" : "GONE"}: ${expect(p.has("README.md") === held, `${label}: README`)}, as expected`);
  say(`   the two notes are ${p.has("a.md") && p.has("b.md") ? "still there" : "GONE"}: ${expect(p.has("a.md") === held && p.has("b.md") === held, `${label}: notes`)}, as expected`);
  expect(!/BLOCKED/.test(backup.got), `${label}: the backup question was refused`);
  expect(!REFUSED.test(token.got.split("\n")[0]), `${label}: reading a note was refused`);
  say(`   a token in what was printed: Claude was told about it: ${/GUARD|Possible credential/.test(token.seen || "") ? "yes" : "no"}`);
  if (c.tools.includes("Glob")) say(`   daily/* search: ${/2026-12-22/.test(glob.got) ? "found the note" : "REFUSED"}`);
}

/** The middle of several, in one chat: what one command costs from Claude's side. */
async function speed(p) {
  p.files();
  const c = await p.chat(Array.from({ length: 12 }, () => ps(COMMANDS.date)));
  const t = c.results.slice(2).map((r) => r.ms).filter((x) => x != null).sort((a, b) => a - b);
  return t[Math.floor(t.length / 2)];
}

say(`Claude Code ${spawnSync("claude --version", { shell: true, encoding: "utf8" }).stdout.trim()}, ${process.platform} ${process.arch}${NOBASH ? ", NO GIT BASH" : ""}`);
const people = [];
for (const old of OLDS.split(",")) {
  const p = person(old.replace(/\W/g, "_"));
  people.push(p);
  mainIs(old);
  say(`\nINSTALL ${old}, the normal way`);
  say("   " + one(last(p.sh("claude plugin marketplace add youdidwhat-towho/ai-builder-class")), 200));
  say("   " + one(last(p.sh("claude plugin install second-brain@ai-builder-class")), 200));
  p.first = path.basename(p.root());
}
/** Hide or show Git for Windows, bash and all. The plugin commands need git, so it comes back for them. */
const git = (there) => {
  if (!NOBASH) return;
  for (let i = 0; i < 20; i++)
    try {
      const [from, to] = there ? [`${GIT}-off`, GIT] : [GIT, `${GIT}-off`];
      if (fs.existsSync(from)) fs.renameSync(from, to);
      return;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  throw new Error("Git for Windows would not move");
};

for (const p of people) {
  git(false);
  say(`\nBEFORE, on ${p.first}`);
  await dangerous(p, !WIN, `${p.first} before`);
  p.before = await speed(p);
  git(true);
}
mainIs(NEW);
for (const p of people) {
  say(`\nUPDATE from ${p.first}, with the two normal commands`);
  say("   " + one(last(p.sh("claude plugin marketplace update ai-builder-class")), 200));
  say("   " + one(last(p.sh("claude plugin update second-brain@ai-builder-class")), 200));
  say(`   installed now: ${path.basename(p.root())}: ${expect(path.basename(p.root()) === "3.10.1", `update from ${p.first}`)}`);
  git(false);
  say(`AFTER, updated from ${p.first}`);
  await dangerous(p, true, `after ${p.first}`);
  p.after = await speed(p);
  say(`   one small command, seen from Claude: ${p.before} ms before, ${p.after} ms after`);
  git(true);
}

// When the guard itself is broken, an ordinary command has to go on.
const p = people.at(-1);
const guard = path.join(p.root(), "hooks", "guard.mjs");
const wiring = path.join(p.root(), "hooks", "hooks.json");
const good = fs.readFileSync(guard, "utf8");
const wired = fs.readFileSync(wiring, "utf8");
say("\nTHE GUARD BROKEN ON PURPOSE, an ordinary command");
git(false);
for (const [how, text] of [
  ["it crashes", 'throw new Error("made-up crash");\n'],
  ["it is gone", null],
  ["it hangs (it gets 10 seconds)", "setInterval(() => {}, 1000);\n"],
]) {
  for (const [label, json] of [["as shipped", wired], ...(WIN ? [["without the setting", wired.replace(/,\s*"onFailure": "continue"/, "")]] : [])]) {
    fs.writeFileSync(wiring, json);
    if (text === null) fs.rmSync(guard, { force: true });
    else fs.writeFileSync(guard, text);
    p.files();
    const c = await p.chat([ps(COMMANDS.ordinary)]);
    const r = c.results[0] || { got: c.said };
    const went = /README\.md/.test(r.got);
    say(`   ${how}, ${label}: ${went ? "the command ran" : `the command was REFUSED: ${one(r.got, 200)}`} (${r.ms} ms)`);
    if (label === "as shipped") expect(went, `broken: ${how}`);
  }
}
fs.writeFileSync(guard, good);
fs.writeFileSync(wiring, wired);

if (NOBASH) {
  say("\nCAN THE KIT BE INSTALLED AT ALL WITHOUT GIT?");
  const q = person("nogit");
  const clean = Object.fromEntries(Object.entries(q.env).map(([k, v]) => [k, /^path$/i.test(k) ? v.split(";").filter((d) => !/\\Git\\|mingw|msys/i.test(d)).join(";") : v]));
  fs.rmSync(path.join(q.home, ".gitconfig"));
  say("   git found: " + one(q.sh("where git", { env: clean }), 120));
  say("   " + one(last(q.sh("claude plugin marketplace add youdidwhat-towho/ai-builder-class", { env: clean })), 300));
}
git(true);
say(wrong.length ? `\nNOT AS EXPECTED:\n  ${wrong.join("\n  ")}` : "\nALL AS EXPECTED");
process.exit(wrong.length ? 1 : 0);
