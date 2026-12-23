#!/usr/bin/env node
// The one path that never changes.
//
//   node ~/.claude/second-brain/run.mjs backup
//
// A plugin update puts the new version in a new folder and Claude Code clears
// the old one about two weeks later. The nightly jobs and the status bar used
// to name the version's own folder, so after an update they ran old code, and
// then nothing at all. Now they name this file. It lives outside the versions,
// finds the one that is installed today, and runs the script from there.
//
// It is copied out of the plugin by setup and by lib/paths.mjs. It uses only
// what is in this file, because everything else may have moved.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ID = "second-brain@ai-builder-class";

const json = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
export const byVersion = (a, b) => {
  const n = (v) => path.basename(v).split(".").map(Number);
  const [x, y] = [n(a), n(b)];
  return y[0] - x[0] || y[1] - x[1] || y[2] - x[2] || 0;
};

/** Folders that could hold the script, best first. */
export function versions(known = json(path.join(HERE, "installed.json"))?.root) {
  if (!known) return [];
  const all = path.dirname(known); // .../cache/ai-builder-class/second-brain
  const plugins = path.resolve(all, "..", "..", "..");
  // A copy installed for one project does not speak for the whole machine.
  const list = (json(path.join(plugins, "installed_plugins.json"))?.plugins?.[ID] || []).filter((i) => i?.installPath);
  const paths = (mine) => list.filter((i) => (i.scope === "user") === mine).map((i) => i.installPath).sort(byVersion);
  const recorded = [...paths(true), ...paths(false)];
  let others = [];
  try {
    others = fs.readdirSync(all).filter((n) => /^\d+\.\d+\.\d+$/.test(n)).map((n) => path.join(all, n)).sort(byVersion);
  } catch {
    // the kit runs from a folder of its own, not from Claude Code's plugins
  }
  return [...new Set([...recorded, known, ...others])];
}

async function main() {
  const [, , job, ...rest] = process.argv;
  if (!/^[a-z]+$/.test(job || "")) throw new Error("say which job to run");
  const script = versions().map((root) => path.join(root, "hooks", `${job}.mjs`)).find((f) => fs.existsSync(f));
  if (!script) throw new Error(`no installed second brain has a "${job}" job. Open Claude and run /setup.`);
  const file = fs.realpathSync(script);
  process.argv = [process.argv[0], file, ...rest]; // the script checks that it was started by name
  await import(pathToFileURL(file).href);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(`second brain: ${err.message}`);
    process.exitCode = 1;
  });
}
