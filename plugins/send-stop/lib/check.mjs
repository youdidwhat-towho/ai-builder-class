#!/usr/bin/env node
// Is the send stop really stopping things? Runs it the way Claude does, on
// made-up calls. Nothing is sent: the calls are only judged, never carried out.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadSettings, SETTINGS } from "./rules.mjs";

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "hooks", "send-stop.mjs");
let bad = 0;
const say = (ok, what, more = "") => {
  if (!ok) bad++;
  console.log(`  [${ok ? "  OK  " : " FAIL "}] ${what}${more ? `: ${more}` : ""}`);
};

function judge(tool_name, tool_input, permission_mode) {
  const r = spawnSync("node", [HOOK], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input, permission_mode, cwd: os.tmpdir() }),
    encoding: "utf8",
    timeout: 20_000,
  });
  if (r.status === 2) return /IS BROKEN/.test(r.stderr) ? "broken" : "refused";
  if (r.status !== 0) return "broken";
  return /"permissionDecision":"ask"/.test(r.stdout) ? "card" : "passes";
}

console.log("\n  SEND STOP CHECK (nothing is sent)\n  ----------------------------------------------------");
const mail = ["mcp__Mail__send_message", { to: "nobody@example.com" }];
for (const [what, tool, input, mode, want] of [
  ["Sending mail shows a card at your desk", ...mail, "auto", "card"],
  ["Sending mail is refused where nobody can answer", ...mail, "bypassPermissions", "refused"],
  ["Sending from a Mac app shows a card", "Bash", { command: "osascript -e 'tell application \"Messages\" to send \"x\" to buddy \"y\"'" }, "auto", "card"],
  ["A calendar invite shows a card", "mcp__Calendar__create_event", { attendees: ["nobody@example.com"] }, "auto", "card"],
  ["Reading mail goes straight through", "mcp__Mail__search_messages", { q: "x" }, "auto", "passes"],
  ["Making a draft goes straight through", "mcp__Mail__create_draft", { to: "nobody@example.com" }, "auto", "passes"],
]) {
  const got = judge(tool, input, mode);
  say(got === want, what, got === want ? "" : `it was "${got}", should be "${want}"`);
}

const cfg = loadSettings();
if (cfg.problem) say(false, "Your settings file", cfg.problem);
if (cfg.batches === "allow") console.log(`  [ NOTE ] These start without a click, by your choice: ${cfg.batchScripts.map((p) => path.basename(p)).join(", ") || "none listed"}`);
for (const s of cfg.batchScripts) if (!fs.existsSync(s)) console.log(`  [ NOTE ] ${s} is on your batch list but isn't there`);

let on = null;
try {
  const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude", "settings.json"), "utf8"));
  on = Object.entries(s.enabledPlugins || {}).some(([k, v]) => k.startsWith("send-stop@") && v === true);
  say(!s.disableAllHooks, "Automatic checks are allowed to run", s.disableAllHooks ? '"disableAllHooks" is on in your Claude settings, so the send stop never runs' : "");
} catch {
  /* reported just below */
}
say(on === true, "Switched on for every chat on this computer", on ? "" : "it isn't enabled in ~/.claude/settings.json");
console.log(bad ? `\n  ${bad} thing(s) wrong. Treat the send stop as OFF.\n` : `\n  Working. Your own settings go in ${SETTINGS.replace(os.homedir(), "~")}\n`);
process.exit(bad ? 1 : 0);
