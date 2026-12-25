#!/usr/bin/env node
// The kit's own tests. No dependencies, runs on any machine with Node 18+.
//
//   node scripts/test-kit.mjs
//
// Each test names a promise the kit makes to a customer and checks the file
// that keeps it. check-parity.sh covers the two install routes; this covers
// what is inside them.

import fs from "node:fs";
import os from "node:os";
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

/**
 * A throwaway home folder with a vault in it, so a test can run the real
 * scripts the way Claude Code does without touching anyone's own vault.
 */
function withHome(fn) {
  // realpath: the Mac temp folder is a symlink, and search.mjs compares paths.
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kit-test-")));
  const vault = path.join(home, "second-brain");
  const put = (rel, text) => {
    const f = path.join(home, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  const run = (script, ...args) => {
    const r = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    assert(r.status === 0, `${path.basename(script)} exited ${r.status}: ${r.stdout}${r.stderr}`);
    return r.stdout;
  };
  try {
    fs.mkdirSync(vault);
    fn({ home, vault, put, run });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test("search leaves blank templates out of the index, and drops ones indexed before", () => {
  withHome(({ home, vault, put, run }) => {
    // The real search.mjs, with a stand-in for the 90MB embedding model.
    fs.cpSync(path.join(PLUGIN, "lib"), path.join(home, "kit", "lib"), { recursive: true });
    const stub = "kit/node_modules/@huggingface/transformers";
    put(`${stub}/package.json`, '{"name":"@huggingface/transformers","type":"module","main":"index.js"}');
    put(`${stub}/index.js`, "export const pipeline = async () => async () => ({ data: [1, 0] });");
    fs.cpSync(path.join(PLUGIN, "vault-template"), vault, { recursive: true });
    put("second-brain/projects/van.md", "# Van repair\nWaiting on a part for the van.\n");
    const tpl = path.join("_templates", "project.md");
    const mtime = fs.statSync(path.join(vault, tpl)).mtimeMs;
    put("second-brain/.search-index.json", JSON.stringify({ entries: [{ file: tpl, mtime, text: "old", vec: [1, 0] }] }));
    run(path.join(home, "kit", "lib", "search.mjs"), "--reindex");
    const files = JSON.parse(fs.readFileSync(path.join(vault, ".search-index.json"), "utf8")).entries.map((e) => e.file);
    assert(files.includes(path.join("projects", "van.md")), `the real note is not indexed: ${files.join(", ")}`);
    const blanks = files.filter((f) => f.startsWith("_templates"));
    assert(!blanks.length, `blank templates are in the index: ${blanks.join(", ")}`);
  });
});

const GREETING = path.join(PLUGIN, "hooks", "session-start.mjs");

test("opening screen gives name, work and what they are working on, and nothing else from MEMORY.md", () => {
  withHome(({ put, run }) => {
    put(
      "second-brain/MEMORY.md",
      "# MEMORY\n\n- name: Sam\n- work: I run a bike repair shop\n- timezone: Pacific\n\n" +
        "## What keeps falling through\nCalling suppliers back\n\n" +
        "## Working on now\n<!-- a hidden note -->\n- The spring tune-up list\n- \nHiring a second mechanic\n\n" +
        "## Waiting on me\n- work: a private decision\n"
    );
    const out = run(GREETING);
    for (const want of ["Sam", "I run a bike repair shop", "The spring tune-up list", "Hiring a second mechanic"])
      assert(out.includes(want), `missing "${want}"`);
    for (const no of ["Pacific", "Calling suppliers back", "a hidden note", "a private decision"])
      assert(!out.includes(no), `printed "${no}", which it should not`);
  });
});

test("opening screen prints no work lines when those answers are blank or still placeholders", () => {
  withHome(({ vault, put, run }) => {
    fs.cpSync(path.join(PLUGIN, "vault-template"), vault, { recursive: true });
    assert(!/YOUR WORK|WORKING ON NOW/.test(run(GREETING)), "the shipped MEMORY.md produced a work line");
    put(
      "second-brain/MEMORY.md",
      "# MEMORY\n\n- name: Sam\n- work:\n- timezone: Pacific\n\n## Working on now\n<their answer to 4>\n\n## Waiting on me\n- work: a private decision\n"
    );
    const out = run(GREETING);
    assert(!/YOUR WORK|WORKING ON NOW|Pacific|their answer|a private decision/.test(out), `blank answers printed:\n${out}`);
  });
});

test("both first-run interviews write the lines the opening screen reads", () => {
  for (const f of [
    "plugins/second-brain/vault-template/BOOTSTRAP.md",
    "plugins/second-brain/skills/second-brain-onboarding/SKILL.md",
  ])
    for (const line of ["- name:", "- work:", "## Working on now"])
      assert(read(f).includes(line), `${f} never writes "${line}"`);
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
