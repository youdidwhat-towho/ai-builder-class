#!/usr/bin/env node
// The hook behind the memory features. lib/memory.mjs does the work.
//
//   memory.mjs turn      Stop, StopFailure: save the notes this turn changed,
//                        and hand off once when the chat is almost full
//   memory.mjs shorten   PreCompact: write the chat down before it is shortened
//   memory.mjs close     SessionEnd: write down what mattered
//   opened()             called by session-start.mjs: has every other chat
//                        looked at, the way the timed job does (hooks/notes.mjs)
//
// Closing gets a second and a half before Claude Code stops waiting, so that
// one starts a separate process and leaves. The process outlives the window.
//
// Whatever goes wrong in here, the chat goes on.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { vaultPath, today } from "../lib/vault.mjs";
import { kitHome } from "../lib/platform.mjs";
import { personCouldBeHere, squash } from "../lib/chat.mjs";
import { turnEnded, beforeShortening, chatEnded, chatOpened, sweep } from "../lib/memory.mjs";

function payload() {
  try {
    return JSON.parse(fs.readFileSync(0, "utf8")) || {};
  } catch {
    return {};
  }
}

/** Do this in a process of its own, and do not wait for it. */
function apart(what, data, vault) {
  spawn(process.execPath, [fileURLToPath(import.meta.url), what, JSON.stringify(data)], { detached: true, stdio: "ignore", windowsHide: true, cwd: vault }).unref();
}

/** A chat opened: lines for Claude to know, usually none. */
export function opened(p, vault) {
  const lines = chatOpened(p, vault);
  if (!lines) return [];
  if (p.source !== "compact") apart("catchup", { session_id: p.session_id }, vault);
  return lines;
}

function main(when) {
  const vault = vaultPath();
  if (!vault) return;
  if (when === "closing") return chatEnded(JSON.parse(process.argv[3]), vault);
  if (when === "catchup") return void sweep(vault, JSON.parse(process.argv[3]).session_id).catch(() => {});
  const p = payload();
  if (when === "turn") {
    const out = turnEnded(p, vault);
    if (out) console.log(JSON.stringify(out));
  } else if (when === "shorten") {
    beforeShortening(p, vault);
  } else if (when === "close") {
    if (personCouldBeHere(p, vault)) apart("closing", { session_id: p.session_id, transcript_path: p.transcript_path }, vault);
  }
}

/** One plain line, once a day at most. */
function sayItBroke(err) {
  const mark = path.join(kitHome(), `memory-problem-${today()}`);
  fs.mkdirSync(kitHome(), { recursive: true });
  if (fs.existsSync(mark)) return;
  fs.writeFileSync(mark, String(err.stack || err), "utf8");
  console.log(JSON.stringify({ systemMessage: `Second brain: the automatic save hit a problem (${squash(err.message).slice(0, 120)}). Your chat goes on and your files are safe.` }));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main(process.argv[2]);
  } catch (err) {
    try {
      if (process.argv[2] === "turn") sayItBroke(err);
    } catch {
      // not even that: stay quiet, the chat matters more
    }
  }
}
