#!/usr/bin/env node
// The send stop, as Claude Code runs it: before every shell command, every
// connected tool, and every edit that could switch it off.
//
// It fails CLOSED and says so. If it can't judge, nothing goes out. Three
// layers, because each one alone has a hole:
//   1. any trouble in here, a hang included, exits 2 (refused)
//   2. hooks.json sets onFailure "block" for when this file can't even start
//   3. hooks.json runs a one-line shell check beside it, because Claude Code
//      before 2.1.295 ignores onFailure, and phone bots carry older copies
//
// What counts as sending lives in ../lib/rules.mjs.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOG = path.join(os.homedir(), ".claude", "send-stop.log");
const PATIENCE = 6000; // hooks.json allows 15 seconds; after that an older Claude lets the call through

/** One line for each stop: when, where, what kind. Never who it was for or what it said. */
function note(verdict, payload, what) {
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 500_000) fs.renameSync(LOG, LOG + ".old");
    const tool = String(payload?.tool_name || "?").slice(0, 80);
    const kind = String(what || "").split(/ to |, "| "/)[0].replace(/\s+/g, " ").slice(0, 80);
    fs.appendFileSync(LOG, `${new Date().toISOString()}\t${verdict}\t${payload?.permission_mode || "?"}\t${tool}\t${kind}\n`);
  } catch {
    /* the log is a convenience, the stop is not */
  }
}

function broken(err, payload) {
  const why = String(err?.message || err).split("\n")[0].slice(0, 200);
  note("BROKEN", payload, why);
  fs.writeSync(
    2,
    `SEND STOP IS BROKEN, so this was refused: ${why}\n` +
      "Tell the owner in plain words that the send stop is not working and nothing can go out until it is fixed. " +
      "They can run /send-stop-check. Do not try another way.\n"
  );
  process.exit(2);
}

function judge(payload) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./judge.mjs", import.meta.url), { workerData: { payload, kit: path.resolve(HERE, "..") } });
    const slow = setTimeout(() => reject(new Error("it took too long to decide")), PATIENCE);
    w.once("message", (r) => { clearTimeout(slow); resolve(r); });
    w.once("error", (e) => { clearTimeout(slow); reject(e); });
    w.once("exit", () => reject(new Error("it stopped without an answer")));
  });
}

let payload = null;
try {
  payload = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!payload || typeof payload !== "object" || !payload.tool_name) throw new Error("Claude sent a request it could not read");
  const r = await judge(payload);
  if (r?.verdict === "ask") {
    note("asked", payload, r.what);
    fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: r.reason } }) + "\n");
  } else if (r?.verdict === "refuse") {
    note("refused", payload, r.what);
    fs.writeSync(2, r.reason + "\n");
    process.exit(2);
  } else if (r?.verdict !== "allow") throw new Error("it gave no clear answer");
  process.exit(0);
} catch (err) {
  broken(err, payload);
}
