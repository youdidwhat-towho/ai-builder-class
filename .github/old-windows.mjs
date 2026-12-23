// One proof, on a cloud Windows machine that is thrown away: a 2.0.3 install from August, updated the normal way.
// Real Claude Code, real plugin commands, real Task Scheduler. The Claude service is a stand-in, so nobody signs in.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn, spawnSync, execSync } from "node:child_process";

const [OLD, NEW] = process.argv.slice(2);
const HOME = os.homedir();
const vault = path.join(HOME, "second-brain");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "old-"));
const say = (s) => console.log(s);
const sh = (cmd, extra = {}) => {
  const r = spawnSync(cmd, { shell: true, encoding: "utf8", timeout: 240_000, ...extra });
  return `${r.stdout || ""}${r.stderr || ""}`.trim();
};
const last = (s) => s.split(/\r?\n/).filter(Boolean).slice(-1)[0] || "";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { for (const end = Date.now() + ms; Date.now() < end; await wait(400)) if (fn()) return true; return !!fn(); };
const store = path.join(HOME, ".claude", "plugins", "cache", "ai-builder-class", "second-brain");
const task = (j) => `com.secondbrain.${j}`;
const xml = (j) => { const r = spawnSync("schtasks", ["/Query", "/TN", task(j), "/XML"], { encoding: "utf8" }); return r.status ? null : r.stdout.replace(/\0/g, ""); };
const runs = (j) => { const x = xml(j); return x ? `${x.match(/<Command>(.*?)<\/Command>/)?.[1]} ${x.match(/<Arguments>(.*?)<\/Arguments>/)?.[1]}` : "no such job"; };
const result = (j) => (spawnSync("schtasks", ["/Query", "/TN", task(j), "/V", "/FO", "LIST"], { encoding: "utf8" }).stdout.match(/Last Result:\s*(-?\d+)/) || [])[1];
/** Start a job through Windows and see whether it leaves its mark and finishes. */
async function start(j, mark) {
  const f = path.join(vault, mark);
  fs.rmSync(f, { force: true });
  spawnSync("schtasks", ["/Run", "/TN", task(j)]);
  const did = await until(() => fs.existsSync(f), 25_000);
  await until(() => result(j) !== "267009", 40_000); // 267009: still running
  say(`   ${j}: ${did ? "started and finished" : "NOTHING RAN"}, Windows says ${result(j)}${result(j) === "-2147024894" ? " (file not found)" : ""}`);
  return did;
}
const files = () => {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.name === ".git") continue; if (e.isDirectory()) walk(p); else out[path.relative(vault, p)] = createHash("sha256").update(fs.readFileSync(p)).digest("hex"); } };
  walk(vault);
  return out;
};
const compare = (a, b, skip = /^\.(heartbeat|reflected|backup|search-index)/) => ({
  changed: Object.keys(a).filter((f) => !skip.test(f) && b[f] !== a[f]),
  added: Object.keys(b).filter((f) => !skip.test(f) && !(f in a)),
});

// The kit's repo, reached by its real address, so the plugin commands are word for word a customer's.
const far = path.join(tmp, "far.git");
sh(`git clone -q --bare . "${far}"`);
const main = (c) => sh(`git --git-dir "${far}" update-ref refs/heads/main ${c}`);
sh(`git --git-dir "${far}" symbolic-ref HEAD refs/heads/main`);
const url = `file:///${far.replace(/\\/g, "/")}`;
for (const a of ["https://github.com/youdidwhat-towho/ai-builder-class.git", "https://github.com/youdidwhat-towho/ai-builder-class", "git@github.com:youdidwhat-towho/ai-builder-class.git"]) sh(`git config --global --add url."${url}".insteadOf "${a}"`);
// The search engine is 480 MB and has nothing to do with this. A tiny one goes in its place.
const bin = path.join(tmp, "bin");
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "npm.js"), `const fs=require("fs");const d="node_modules/@huggingface/transformers";fs.mkdirSync(d,{recursive:true});fs.writeFileSync(d+"/package.json",'{"name":"@huggingface/transformers","type":"module","main":"index.js"}');fs.writeFileSync(d+"/index.js","export const pipeline = async () => async () => ({ data: [1, 0] });");`);
fs.writeFileSync(path.join(bin, "npm.cmd"), `@node "%~dp0npm.js"\r\n`);
const env = { ...process.env, PATH: `${bin};${process.env.PATH}`, Path: `${bin};${process.env.Path || process.env.PATH}` };

say(`\n1. AUGUST: ${sh("claude --version")}, installing the version that was public on 8/23 and 8/26`);
main(OLD);
say("   " + last(sh("claude plugin marketplace add youdidwhat-towho/ai-builder-class")));
say("   " + last(sh("claude plugin install second-brain@ai-builder-class")));
const oldRoot = path.join(store, fs.readdirSync(store)[0]);
say(sh(`node "${path.join(oldRoot, "lib", "setup.mjs")}"`, { env }).split(/\r?\n/).filter((l) => /\[/.test(l)).map((l) => "   " + l.trim()).join("\n"));
for (const j of ["heartbeat", "reflect", "backup"]) say(`   ${j}: ${runs(j)}`);
say("   started by Windows, as it would be in the morning:");
await start("heartbeat", ".heartbeat");
await start("reflect", ".reflected");

// Four months of use.
const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(vault, f)), { recursive: true }); fs.writeFileSync(path.join(vault, f), t); };
fs.rmSync(path.join(vault, "BOOTSTRAP.md"), { force: true });
put("CLAUDE.md", fs.readFileSync(path.join(vault, "CLAUDE.md"), "utf8") + "\n## My own rule\n- Always say please.\n");
put("MEMORY.md", "# MEMORY\n\n- name: Sam\n- work: I run a kitchen shop\n");
put("daily/2026-10-01.md", "# 2026-10-01\n\n**09:10** grout is gray\n");
put("people/ann.md", "# Ann\nquoted 4,812\n");
const before = files();

say("\n2. TODAY: the two plugin commands");
main(NEW);
say("   " + last(sh("claude plugin marketplace update ai-builder-class")));
say("   " + last(sh("claude plugin update second-brain@ai-builder-class")));
const newRoot = path.join(store, fs.readdirSync(store).sort((a, b) => b.split(".")[0] - a.split(".")[0] || b.split(".")[1] - a.split(".")[1])[0]);
say(`   installed now: ${path.basename(newRoot)}; the jobs still say: ${runs("heartbeat").slice(-60)}`);

say("\n3. CLAUDE IS OPENED AGAIN");
fs.writeFileSync(path.join(tmp, "control.json"), "{}");
const api = spawn(process.execPath, [".github/fake-api.mjs", path.join(tmp, "control.json"), path.join(tmp, "api.log")]);
const port = await new Promise((r) => api.stdout.once("data", (d) => r(String(d).trim())));
say("   " + last(sh('claude -p "hello"', { cwd: vault, input: "", env: { ...env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: "fake-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } })) + "  (Claude answered)");
api.kill();
const note = path.join(HOME, ".claude", "second-brain", "installed.json");
await until(() => { try { return JSON.parse(fs.readFileSync(note, "utf8")).repaired; } catch { return false; } }, 60_000);
say("   repair: " + JSON.stringify({ ...JSON.parse(fs.readFileSync(note, "utf8")), root: undefined }));
let c = compare(before, files());
say(`   their notes: ${c.changed.length ? "CHANGED " + c.changed : "every file the same"}; added: ${c.added.join(", ") || "nothing"}`);
for (const j of ["heartbeat", "reflect", "backup"]) say(`   ${j}: ${runs(j)}`);
await start("heartbeat", ".heartbeat");
await start("reflect", ".reflected");

say("\n4. /setup, ONCE, because August's version had no backup");
const mid = files();
say(sh(`node "${path.join(newRoot, "lib", "setup.mjs")}"`, { env }).split(/\r?\n/).filter((l) => /\[/.test(l)).map((l) => "   " + l.trim()).join("\n"));
c = compare(mid, files());
say(`   their notes: ${c.changed.length ? "CHANGED " + c.changed : "every file the same"}; added: ${c.added.join(", ") || "nothing"}`);
say(`   backup: ${runs("backup")}`);
const ok = await start("backup", ".backup");
say("   what it wrote: " + (ok ? fs.readFileSync(path.join(vault, ".backup"), "utf8").replace(/\s+/g, " ") : "nothing"));
say("   in history: " + sh("git log --format=%s -3", { cwd: vault }).replace(/\n/g, "; ") + " | people/ann.md saved: " + (sh("git ls-tree -r --name-only HEAD people/ann.md", { cwd: vault }) === "people/ann.md"));
say(sh(`node "${path.join(newRoot, "lib", "doctor.mjs")}"`).split(/\r?\n/).filter((l) => /\[/.test(l)).map((l) => "   " + l.trim().slice(0, 170)).join("\n"));
process.exit(ok && !c.changed.length ? 0 : 1);
