// Everything that differs between a Mac and a Windows machine, in one file.
//
// Design rule for this whole kit: platform branches live here and nowhere
// else. The old kit leaked Bash into a settings.json example and shipped a
// `date -v` hook, so a Windows student's install was broken before they
// opened it. One file means one place to audit, and one place to fix when
// a real Windows machine finally proves me wrong.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const IS_WIN = process.platform === "win32";
export const IS_MAC = process.platform === "darwin";

/**
 * Quote a path for embedding in a hook command string.
 *
 * Hook commands are handed to a shell: cmd.exe on Windows, sh elsewhere.
 * People put vaults in folders like "My Business Notes", so spaces are
 * not hypothetical. Double quotes work in both shells; the
 * difference is what else needs escaping inside them.
 */
export function quote(p) {
  if (IS_WIN) {
    // cmd.exe has no escape character inside double quotes. A path
    // containing a double quote cannot be represented, so refuse rather
    // than emit a command that silently does the wrong thing.
    if (p.includes('"')) {
      throw new Error(`Path contains a double quote, which cmd.exe cannot handle: ${p}`);
    }
    return `"${p}"`;
  }
  return `"${p.replace(/(["$`\\])/g, "\\$1")}"`;
}

/** The hook command that runs one of our Node scripts. */
export function nodeCommand(scriptPath) {
  return `node ${quote(scriptPath)}`;
}

/** Where scheduled-job artifacts live. */
export function kitHome() {
  return path.join(os.homedir(), ".claude", "second-brain");
}

/**
 * Register a daily scheduled job.
 *
 * Mac: launchd via a plist in ~/Library/LaunchAgents.
 * Windows: Task Scheduler via schtasks.exe.
 *
 * Returns {ok, detail}. Never throws: a machine that will not accept a
 * scheduled job should still finish the install with everything else
 * working, and say so loudly rather than fail the whole run.
 */
export function scheduleDaily({ label, scriptPath, args = [], hour, minute }) {
  try {
    return IS_WIN
      ? scheduleWindows({ label, scriptPath, args, hour, minute })
      : scheduleLaunchd({ label, scriptPath, args, hour, minute });
  } catch (err) {
    return { ok: false, detail: err.message };
  }
}

/**
 * Register a job that runs every few minutes, all day.
 *
 * Mac: launchd, with an interval. A Mac that was asleep runs it once when it
 * wakes. Windows: Task Scheduler, started through a small script so that no
 * window flashes on the screen every time it runs.
 *
 * Returns {ok, detail}. Never throws.
 */
export function scheduleEvery({ label, scriptPath, args = [], minutes }) {
  try {
    if (!IS_WIN) {
      const file = path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
      const had = fs.existsSync(file);
      try {
        return scheduleLaunchd({ label, scriptPath, args, every: minutes * 60 });
      } catch (err) {
        // The Mac refused it. A new job file with no job behind it is not left
        // lying there. One that was there before stays: the Mac loads it again
        // the next time the person logs in.
        if (!had) fs.rmSync(file, { force: true });
        throw err;
      }
    }
    // wscript is a windowed program, so nothing appears. node by itself opens a console.
    const quiet = path.join(kitHome(), "quiet.vbs");
    fs.mkdirSync(kitHome(), { recursive: true });
    fs.writeFileSync(
      quiet,
      [
        "' Starts a second brain job with no window. Written by setup.",
        'Set sh = CreateObject("WScript.Shell")',
        'cmd = ""',
        "For Each a In WScript.Arguments",
        '  cmd = cmd & " """ & a & """"',
        "Next",
        "sh.Run Trim(cmd), 0, False",
        "",
      ].join("\r\n"),
      "utf8"
    );
    const tr = [`wscript.exe "${quiet}" "${process.execPath}" "${scriptPath}"`, ...args].join(" ");
    execFileSync("schtasks", ["/Create", "/F", "/SC", "MINUTE", "/MO", String(minutes), "/TN", label, "/TR", tr], { stdio: "pipe", windowsHide: true });
    return { ok: true, detail: `Task Scheduler job "${label}" every ${minutes} minutes` };
  } catch (err) {
    return { ok: false, detail: (err.stderr?.toString() || err.message || "").trim().split("\n")[0] };
  }
}

/** Take one of our jobs away. Quiet when it is not there. */
export function unschedule(label) {
  try {
    if (IS_WIN) execFileSync("schtasks", ["/Delete", "/F", "/TN", label], { stdio: "pipe", windowsHide: true });
    else {
      const plist = path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
      if (!fs.existsSync(plist)) return false; // not ours to look for
      try {
        execFileSync("launchctl", ["bootout", `gui/${process.getuid()}/${label}`], { stdio: "pipe" });
      } catch {
        // not loaded
      }
      fs.rmSync(plist, { force: true });
    }
    return true;
  } catch {
    return false;
  }
}

function scheduleWindows({ label, scriptPath, args, hour, minute }) {
  const nodeExe = process.execPath;
  // schtasks takes the whole command as one /TR value, with plain quotes in
  // it. Node already escapes them for the command line. Escaping them here as
  // well stored a stray \" on both sides of each path, and Windows then could
  // not find the program: until 3.10.0 no nightly job ever started there.
  const tr = [`"${nodeExe}" "${scriptPath}"`, ...args].join(" ");
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

  execFileSync(
    "schtasks",
    ["/Create", "/F", "/SC", "DAILY", "/TN", label, "/TR", tr, "/ST", time],
    { stdio: "pipe" }
  );
  return { ok: true, detail: `Task Scheduler job "${label}" at ${time} daily` };
}

function scheduleLaunchd({ label, scriptPath, args, hour, minute, every }) {
  const dir = path.join(os.homedir(), "Library", "LaunchAgents");
  fs.mkdirSync(dir, { recursive: true });
  const plistPath = path.join(dir, `${label}.plist`);
  const logDir = kitHome();
  fs.mkdirSync(logDir, { recursive: true });

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${scriptPath}</string>${args.map((a) => `\n    <string>${a}</string>`).join("")}
  </array>
  ${
    every
      ? `<key>StartInterval</key><integer>${every}</integer>\n  <key>ProcessType</key><string>Background</string>`
      : `<key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key><integer>${hour}</integer>
    <key>Minute</key><integer>${minute}</integer>
  </dict>`
  }
  <key>StandardOutPath</key><string>${path.join(logDir, label + ".log")}</string>
  <key>StandardErrorPath</key><string>${path.join(logDir, label + ".err.log")}</string>
  <key>RunAtLoad</key><false/>
</dict>
</plist>
`;
  fs.writeFileSync(plistPath, plist, "utf8");

  // bootout first so a re-run replaces cleanly instead of erroring.
  const uid = process.getuid ? process.getuid() : 501;
  try {
    execFileSync("launchctl", ["bootout", `gui/${uid}/${label}`], { stdio: "pipe" });
  } catch {
    // not loaded yet, which is the normal first-install case
  }
  execFileSync("launchctl", ["bootstrap", `gui/${uid}`, plistPath], { stdio: "pipe" });

  if (every) return { ok: true, detail: `launchd job "${label}" every ${every / 60} minutes` };
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return { ok: true, detail: `launchd job "${label}" at ${time} daily` };
}

/**
 * Make sure `claude` and `node` are on PATH in every shell startup file.
 *
 * Mac only, and only when the tools live under the home folder (a user-local
 * install, no Homebrew, no sudo). A client's login shell was bash while the
 * install had only taught zsh, so `claude` was "command not found" the next
 * morning in a terminal the install never opened. Five files, one line each,
 * idempotent. Returns {ok, detail}.
 */
export function ensureToolsOnPath() {
  if (IS_WIN) return { ok: true, detail: "not needed on Windows" };
  const home = os.homedir();
  const dirs = new Set();
  const nodeDir = path.dirname(process.execPath);
  if (nodeDir.startsWith(home)) dirs.add(nodeDir);
  try {
    const found = execFileSync("sh", ["-lc", "command -v claude"], { encoding: "utf8", stdio: "pipe" }).trim();
    if (found) {
      const real = fs.realpathSync(found);
      for (const d of [path.dirname(found), path.dirname(real)]) if (d.startsWith(home)) dirs.add(d);
    }
  } catch {
    // not found from here; nothing to add
  }
  if (!dirs.size) return { ok: true, detail: "tools are system-wide, nothing to add" };
  const line = `export PATH="${[...dirs].map((d) => d.replace(home, "$HOME")).join(":")}:$PATH"`;
  const files = [".zprofile", ".zshrc", ".bash_profile", ".bashrc", ".profile"];
  const touched = [];
  for (const f of files) {
    const file = path.join(home, f);
    const have = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if ([...dirs].every((d) => have.includes(d) || have.includes(d.replace(home, "$HOME")))) continue;
    fs.appendFileSync(file, `\n# second brain: user-local tools\n${line}\n`, "utf8");
    touched.push(f);
  }
  return { ok: true, detail: touched.length ? `added to ${touched.join(", ")}` : "already present in every shell" };
}

/** Is a scheduled job of ours registered? Used by /doctor. */
export function scheduleExists(label) {
  try {
    if (IS_WIN) {
      execFileSync("schtasks", ["/Query", "/TN", label], { stdio: "pipe" });
      return true;
    }
    const out = execFileSync("launchctl", ["list"], { encoding: "utf8" });
    return out.includes(label);
  } catch {
    return false;
  }
}

/**
 * Will this Mac be awake for the nightly jobs? Read only: never changes a
 * setting.
 *
 * On 2026-12-19 an "always on" desktop Mac turned out to sleep after 30
 * minutes, with restart after a power failure switched off. launchd runs a
 * job that came due during sleep only when the Mac next wakes, so the 10 PM
 * reflection and the 10:20 PM backup ran the next morning, or never, if the
 * power had blinked and the Mac stayed off. Nothing said so.
 *
 * Takes the text of `pmset -g` so it can be tested without a Mac.
 * Returns {sleepMinutes, autorestart, problems: [..]}. sleepMinutes is null
 * when the line is missing; autorestart is null on Macs that do not have
 * the setting (laptops).
 */
export function parseSleepSettings(text) {
  const num = (key) => {
    const m = text.match(new RegExp(`^\\s*${key}\\s+(\\d+)`, "m"));
    return m ? Number(m[1]) : null;
  };
  const disabled = num("SleepDisabled") === 1;
  const sleepMinutes = disabled ? 0 : num("sleep");
  const autorestart = num("autorestart");
  const problems = [];
  if (sleepMinutes > 0)
    problems.push(`goes to sleep after ${sleepMinutes} minutes idle, so the nightly jobs wait until someone wakes it`);
  if (autorestart === 0)
    problems.push("stays off after a power cut until someone presses the power button");
  return { sleepMinutes, autorestart, problems };
}

/** Run `pmset -g` on a Mac. Returns the text, or null anywhere else or on error. */
export function readSleepSettings() {
  if (!IS_MAC) return null;
  try {
    return execFileSync("pmset", ["-g"], { encoding: "utf8", stdio: "pipe" });
  } catch {
    return null;
  }
}
