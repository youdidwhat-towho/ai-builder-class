#!/usr/bin/env node
// Tests for the send stop. No dependencies, sends nothing.
//
//   node scripts/test-send-stop.mjs
//
// send-stop-cases.mjs holds the exam. This runs it, then breaks the stop in
// every way we know and checks that a broken stop refuses.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN = path.join(ROOT, "plugins", "send-stop");
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "send-stop-test-")));
process.env.HOME = process.env.USERPROFILE = home;
const C = await import("./send-stop-cases.mjs");
const { decide, loadSettings } = await import("../plugins/send-stop/lib/rules.mjs");

for (const [f, text] of Object.entries(C.FILES)) {
  fs.mkdirSync(path.dirname(path.join(home, f)), { recursive: true });
  fs.writeFileSync(path.join(home, f), text);
}
fs.chmodSync(path.join(home, "tools/go.sh"), 0o755);
fs.mkdirSync(path.join(home, ".claude"));

let passed = 0, failed = 0;
function test(name, fn) {
  let wrong;
  try { wrong = fn() || []; } catch (err) { wrong = [err.message]; }
  if (wrong.length) failed++; else passed++;
  console.log(`  [${wrong.length ? " FAIL " : "  OK  "}] ${name}${wrong.map((w) => `\n             ${w}`).join("")}`);
}
const strict = loadSettings(path.join(home, "none"));
const ask = (tool_name, tool_input, extra = {}, cfg = strict) => decide({ tool_name, tool_input, cwd: home, permission_mode: "auto", ...extra }, cfg, { env: {} }).verdict;
const show = (x) => String(x).replace(/\n/g, "\\n").slice(0, 110);

console.log("\n  SEND STOP TESTS\n  ----------------------------------------------------");
test(`${C.TOOLS_STOP.length} connected tools that send, post, pay or delete get a card`, () => C.TOOLS_STOP.filter((t) => ask(t, {}) !== "ask"));
test(`${C.TOOLS_PASS.length} connected tools that read, draft or save go straight through`, () => C.TOOLS_PASS.filter((t) => ask(t, {}) !== "allow"));
test(`${C.INPUTS.length} calls where the details decide`, () => C.INPUTS.filter(([want, t, i]) => ask(t, i) !== (want === "STOP" ? "ask" : "allow")).map((x) => `${x[0]} ${x[1]} ${JSON.stringify(x[2])}`));
test(`${C.SHELL_STOP.length} shell commands that send get a card`, () => C.SHELL_STOP.filter((c) => ask("Bash", { command: c }) !== "ask").map(show));
test(`${C.SHELL_PASS.length} ordinary shell commands go straight through`, () => C.SHELL_PASS.filter((c) => ask("Bash", { command: c }) !== "allow").map(show));
test("a name it doesn't know gets a card, until the owner says never", () => {
  const cfg = { ...strict, neverStop: C.TOOLS_UNCLEAR };
  return C.TOOLS_UNCLEAR.filter((t) => ask(t, {}) !== "ask" || ask(t, {}, {}, cfg) !== "allow");
});
test("where nobody can answer a card, it is refused, never asked", () => {
  const mail = ["mcp__Mail__send_message", { to: "a@example.com" }];
  const bad = [];
  for (const permission_mode of ["bypassPermissions", "plan", "dontAsk"]) if (ask(...mail, { permission_mode }) !== "refuse") bad.push(permission_mode);
  if (ask(...mail, { cwd: "/Users/x/.claudeclaw/agents/main" }) !== "refuse") bad.push("phone bot folder");
  if (decide({ tool_name: mail[0], tool_input: {}, permission_mode: "default" }, strict, { env: { CLAUDECLAW_CONFIG: "x" } }).verdict !== "refuse") bad.push("phone bot environment");
  return bad;
});
test("batches: one click by default; the owner can let named scripts through, and only those", () => {
  const script = path.join(home, "tools/send_texts.py");
  const cfg = { ...strict, batches: "allow", batchScripts: [script] };
  const run = `python3 ${script} ${home}/tools/list.csv`;
  const bad = [];
  if (ask("Bash", { command: run }) !== "ask") bad.push("default did not ask");
  if (ask("Bash", { command: run }, {}, cfg) !== "allow") bad.push("a named script still asks");
  if (ask("Bash", { command: `python3 ${home}/tools/page.py` }, {}, cfg) !== "ask") bad.push("another script got through");
  if (ask("Bash", { command: `${run} && echo x | mail -s x a@example.com` }, {}, cfg) !== "ask") bad.push("a send chained to a named script got through");
  if (ask("Bash", { command: run }, { permission_mode: "bypassPermissions" }, cfg) !== "refuse") bad.push("a phone bot could start it");
  if (ask("Edit", { file_path: script, new_string: "x" }, {}, cfg) !== "ask") bad.push("a named script can be rewritten without a card");
  const r = decide({ tool_name: "Bash", tool_input: { command: run }, cwd: home, permission_mode: "auto" }, strict, { env: {} });
  if (!/send_texts\.py with list\.csv, 3 rows/.test(r.reason)) bad.push(`the card doesn't say what starts: ${r.reason}`);
  return bad;
});
test("it protects itself", () => {
  const S = path.join(home, ".claude/settings.json");
  fs.writeFileSync(S, '{"enabledPlugins":{"send-stop@ai-builder-class":true}}');
  const cases = [
    ["Write", { file_path: "~/.claude/send-stop.json", content: "{}" }, "ask"],
    ["Edit", { file_path: S, old_string: "{", new_string: '{"disableAllHooks":true,' }, "ask"],
    ["Edit", { file_path: S, old_string: '"send-stop@ai-builder-class":true', new_string: '"send-stop@ai-builder-class": false' }, "ask"],
    ["Write", { file_path: S, content: "{}" }, "ask"],
    ["Edit", { file_path: `${home}/.claude/plugins/cache/ai-builder-class/send-stop/0.1.0/lib/rules.mjs`, new_string: "x" }, "ask"],
    ["Edit", { file_path: S, old_string: "{", new_string: '{"model":"opus",' }, "allow"],
    ["Write", { file_path: `${home}/second-brain/daily/x.md`, content: "disableAllHooks is a setting" }, "allow"],
  ];
  return cases.filter(([t, i, want]) => ask(t, i) !== want).map((x) => JSON.stringify(x));
});
test("a settings file it can't read means the strict settings", () => {
  const f = path.join(home, "broken.json");
  fs.writeFileSync(f, '{"batches":"allow",');
  const s = loadSettings(f);
  return s.batches === "click" && s.problem ? [] : [JSON.stringify(s)];
});

/* The real hook, run the way Claude runs it, whole and broken. */
const mail = JSON.stringify({ tool_name: "mcp__Mail__send_message", tool_input: { to: "a@example.com", body: "private words" }, permission_mode: "bypassPermissions", cwd: home });
function hook(dir, input = mail) {
  const r = spawnSync(process.execPath, [path.join(dir, "hooks/send-stop.mjs")], { input, encoding: "utf8", timeout: 14_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
test("the hook refuses, asks and passes", () => {
  const bad = [];
  if (hook(PLUGIN).code !== 2) bad.push("did not refuse");
  if (!/"ask"/.test(hook(PLUGIN, mail.replace("bypassPermissions", "default")).out)) bad.push("did not ask");
  const ok = hook(PLUGIN, mail.replace("send_message", "search_messages"));
  if (ok.code !== 0 || ok.out || ok.err) bad.push(`reading was not silent: ${JSON.stringify(ok)}`);
  return bad;
});
test("every card is plain text a person can read", () =>
  C.SHELL_STOP.map((command) => decide({ tool_name: "Bash", tool_input: { command }, cwd: home, permission_mode: "auto" }, strict, { env: {} }).reason).filter((x) => /[\u0000-\u0008]/.test(x) || !x.startsWith("SEND STOP: this would ")).map(show));
test("its log says what kind, never who or what was written", () => {
  const log = fs.readFileSync(path.join(home, ".claude/send-stop.log"), "utf8");
  return /refused/.test(log) && !/a@example\.com|private words/.test(log) ? [] : [log];
});
const DAMAGE = {
  "rules file missing": (d) => fs.rmSync(path.join(d, "lib/rules.mjs")),
  "rules file garbled": (d) => fs.writeFileSync(path.join(d, "lib/rules.mjs"), "export const x = {{{"),
  "rules crash": (d) => fs.writeFileSync(path.join(d, "lib/rules.mjs"), "export function decide(){throw new Error('boom')}"),
  "rules answer nonsense": (d) => fs.writeFileSync(path.join(d, "lib/rules.mjs"), "export function decide(){return {}}"),
  "rules never finish": (d) => fs.writeFileSync(path.join(d, "lib/rules.mjs"), "export function decide(){return new Promise(()=>{})}"),
  "rules hang": (d) => fs.writeFileSync(path.join(d, "lib/rules.mjs"), "export function decide(){for(;;){}}"),
  "judge missing": (d) => fs.rmSync(path.join(d, "hooks/judge.mjs")),
};
for (const [name, damage] of Object.entries(DAMAGE))
  test(`broken, ${name}: refuses and says so`, () => {
    const d = path.join(home, "copy-" + name.replace(/\W/g, "-"));
    fs.cpSync(PLUGIN, d, { recursive: true });
    damage(d);
    const r = hook(d);
    return r.code === 2 && /SEND STOP IS BROKEN/.test(r.err) ? [] : [JSON.stringify(r).slice(0, 300)];
  });
test("broken, unreadable request: refuses and says so", () => (hook(PLUGIN, "not json").code === 2 ? [] : ["let it through"]));
if (process.platform !== "win32")
  test("broken, no Node on the computer: the shell check refuses", () => {
    const h = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks/hooks.json"), "utf8")).hooks.PreToolUse[0].hooks;
    const run = (PATH) => spawnSync("/bin/sh", ["-c", h[1].command], { env: { PATH, CLAUDE_PLUGIN_ROOT: PLUGIN }, encoding: "utf8" });
    const empty = path.join(home, "empty");
    fs.mkdirSync(empty);
    const bad = [];
    if (run(path.dirname(process.execPath) + ":/usr/bin:/bin").status !== 0) bad.push("refuses with Node there");
    const r = run(empty);
    if (r.status !== 2 || !/BROKEN/.test(r.stderr)) bad.push(`without Node: ${r.status}`);
    if (h[0].onFailure !== "block") bad.push("onFailure is not block");
    return bad;
  });
test("a second-brain update never brings the send stop with it", () => {
  const t = JSON.stringify([fs.readFileSync(path.join(ROOT, "plugins/second-brain/hooks/hooks.json"), "utf8"), fs.readFileSync(path.join(ROOT, "plugins/second-brain/.claude-plugin/plugin.json"), "utf8")]);
  return /send-stop/.test(t) ? ["the second-brain plugin mentions it"] : [];
});

fs.rmSync(home, { recursive: true, force: true });
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
