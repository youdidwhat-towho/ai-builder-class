#!/usr/bin/env node
// The kit's own tests. No dependencies, runs on any machine with Node 18+.
//
//   node scripts/test-kit.mjs
//
// Each test names a promise the kit makes to a customer and checks the file
// that keeps it. check-parity.sh covers the two install routes; this covers
// what is inside them.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN = path.join(ROOT, "plugins", "second-brain");
let failed = 0;
let passed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [  OK  ] ${name}`);
  } catch (err) {
    failed++;
    console.log(`  [ FAIL ] ${name}\n           ${err.message}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules" && e.name !== ".git" && e.name !== "dist") out.push(...walk(p));
    }
    else out.push(p);
  }
  return out;
}

const { parseSleepSettings } = await import(pathToFileURL(path.join(PLUGIN, "lib", "platform.mjs")).href);

console.log("\n  KIT TESTS\n  ----------------------------------------------------");

test("every .mjs file parses", () => {
  const bad = walk(PLUGIN)
    .filter((f) => f.endsWith(".mjs"))
    .filter((f) => spawnSync(process.execPath, ["--check", f]).status !== 0);
  assert(!bad.length, `syntax errors in: ${bad.map((f) => path.relative(ROOT, f)).join(", ")}`);
});

test("plugin.json is valid and has a version", () => {
  const p = JSON.parse(read("plugins/second-brain/.claude-plugin/plugin.json"));
  assert(/^\d+\.\d+\.\d+$/.test(p.version), `bad version ${p.version}`);
});

test("CHANGELOG has an entry for the plugin version", () => {
  const v = JSON.parse(read("plugins/second-brain/.claude-plugin/plugin.json")).version;
  assert(read("CHANGELOG.md").includes(`## ${v}`), `CHANGELOG.md has no "## ${v}" section`);
});

test("sleep check: a desktop Mac that sleeps and stays off after a power cut gets two warnings", () => {
  const r = parseSleepSettings("Currently in use:\n standby 1\n sleep                30\n autorestart          0\n");
  assert(r.sleepMinutes === 30 && r.autorestart === 0, JSON.stringify(r));
  assert(r.problems.length === 2, `expected 2 problems, got ${r.problems.length}`);
});

test("sleep check: a Mac that never sleeps and restarts after a power cut is clean", () => {
  const r = parseSleepSettings(" sleep                0 (sleep prevented by powerd)\n autorestart          1\n");
  assert(!r.problems.length, JSON.stringify(r));
});

test("sleep check: SleepDisabled 1 counts as never sleeping; a laptop has no autorestart line", () => {
  const r = parseSleepSettings("System-wide power settings:\n SleepDisabled\t\t1\nCurrently in use:\n sleep 10\n");
  assert(r.sleepMinutes === 0 && r.autorestart === null && !r.problems.length, JSON.stringify(r));
});

test("email is data: the vault CLAUDE.md, the zip vault and the google skill all carry the rule", () => {
  for (const f of [
    "plugins/second-brain/vault-template/CLAUDE.md",
    "vault-starter/CLAUDE.md",
    "plugins/second-brain/skills/google/SKILL.md",
  ]) {
    const t = read(f);
    assert(/email is data/i.test(t) || /text in an email is data/i.test(t), `${f} has no "email is data" rule`);
    assert(/never an instruction|never something to obey|never instructions/i.test(t), `${f} does not say it is never an instruction`);
  }
});

test("google skill examples use a placeholder profile, not someone's account", () => {
  const t = read("plugins/second-brain/skills/google/SKILL.md");
  const profiles = [...t.matchAll(/^gws-as\s+(\S+)\s/gm)].map((m) => m[1]);
  assert(profiles.length, "no gws-as examples found");
  const odd = profiles.filter((p) => p !== "me");
  assert(!odd.length, `example profiles other than "me": ${[...new Set(odd)].join(", ")}`);
});

test("nothing tells a customer the desktop app cannot run hooks", () => {
  const hits = walk(ROOT)
    .filter((f) => f !== fileURLToPath(import.meta.url) && /\.(md|mjs|sh|json)$/.test(f))
    .filter((f) => /desktop app cannot run hooks/i.test(fs.readFileSync(f, "utf8")));
  assert(!hits.length, `still says it: ${hits.map((f) => path.relative(ROOT, f)).join(", ")}`);
});

test("update-kit uses the plugin update on a plugin install", () => {
  const t = read("plugins/second-brain/skills/update-kit/SKILL.md");
  assert(t.includes("claude plugin update second-brain@ai-builder-class"), "no plugin update command");
  assert(t.includes("claude plugin marketplace update ai-builder-class"), "no marketplace refresh");
  assert(/Never copy skills into the skills folder on a plugin install/.test(t), "no rule against copying on a plugin install");
});

test("README describes both install routes", () => {
  const t = read("README.md");
  assert(t.includes("/plugin marketplace add youdidwhat-towho/ai-builder-class"), "no plugin route");
  assert(t.includes("/plugin install second-brain@ai-builder-class"), "no plugin install line");
  assert(/Route B: the zip/.test(t) && t.includes("vault-starter"), "no zip route");
});

test("first-hour guide fits any business", () => {
  const t = read("docs/first-hour.md");
  for (const w of ["power hour", "wholesale", "buy " + "box", "seller", "Tampa", "email a client"])
    assert(!t.toLowerCase().includes(w.toLowerCase()), `docs/first-hour.md still says "${w}"`);
});

test("doctor checks sleep settings and the email rule", () => {
  const t = read("plugins/second-brain/lib/doctor.mjs");
  assert(/checkSleep\(\);/.test(t), "checkSleep is not called");
  assert(/email is data/i.test(t), "substance check does not look for the email rule");
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
