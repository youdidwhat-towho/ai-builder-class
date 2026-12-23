// Can Claude run one scheduled task and read its result: past the kit's guard, in both shells, without admin rights?
//   node old-windows.mjs            the outside: guard, then starts the inside as an ordinary user
//   node old-windows.mjs inside     setup, run and query, with no admin rights
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ME = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(ME), "..");
const PLUGIN = path.join(REPO, "plugins", "second-brain");
const T = "com.secondbrain.backup";
const RUN = `schtasks /Run /TN ${T}`;
const ASK = `schtasks /Query /TN ${T} /V /FO LIST`;
const bash = "C:\\Program Files\\Git\\bin\\bash.exe";
const one = (r) => `${r.stdout || ""}${r.stderr || ""}`.replace(/\0/g, "").trim();
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const SHELLS = {
  "PowerShell": (c) => spawnSync("powershell", ["-NoProfile", "-Command", c], { encoding: "utf8" }),
  "Git Bash, as written": (c) => spawnSync(bash, ["-c", c], { encoding: "utf8" }),
  "Git Bash, double slashes": (c) => spawnSync(bash, ["-c", c.replace(/ \/(?=[A-Z])/g, " //")], { encoding: "utf8" }),
  "Git Bash, calling PowerShell": (c) => spawnSync(bash, ["-c", `powershell -NoProfile -Command "${c}"`], { encoding: "utf8" }),
};

if (process.argv[2] === "inside") {
  const vault = path.join(os.homedir(), "second-brain");
  fs.mkdirSync(path.join(os.homedir(), ".claude"), { recursive: true }); // Claude Code makes this on a real PC
  console.log("admin rights:", spawnSync("net", ["session"], { encoding: "utf8" }).status === 0 ? "YES" : "no");
  const setup = spawnSync(process.execPath, [path.join(PLUGIN, "lib", "setup.mjs")], { encoding: "utf8", env: { ...process.env, PATH: `${process.argv[3]};${process.env.PATH}`, Path: `${process.argv[3]};${process.env.PATH}` } });
  console.log(one(setup).split(/\r?\n/).filter((l) => /Daily jobs|FAIL|WARN/.test(l)).join("\n"));
  for (const [name, sh] of Object.entries(SHELLS)) {
    fs.rmSync(path.join(vault, ".backup"), { force: true });
    const run = one(sh(RUN)).split(/\r?\n/)[0];
    for (let i = 0; i < 30 && !fs.existsSync(path.join(vault, ".backup")); i++) pause(500);
    pause(1500);
    const got = one(sh(ASK));
    console.log(`${name}: run says "${run}"; backup ran: ${fs.existsSync(path.join(vault, ".backup"))}; ${got.match(/Last Result:\s*-?\d+/)?.[0] || `query says "${got.split(/\r?\n/)[0]}"`}`);
  }
  const cmdlet = one(SHELLS.PowerShell(`Start-ScheduledTask -TaskName '${T}'; Start-Sleep 5; (Get-ScheduledTaskInfo -TaskName '${T}').LastTaskResult`));
  console.log(`PowerShell's own commands: LastTaskResult ${cmdlet}`);
  spawnSync("schtasks", ["/Delete", "/F", "/TN", T]);
  console.log("END");
  process.exit(0);
}

console.log("THE GUARD, the real 3.10.0 script");
const wired = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8")).hooks.PreToolUse[0].matcher;
console.log("  wired for:", wired, "| sees the PowerShell tool:", new RegExp(`^(${wired})$`).test("PowerShell"));
for (const command of [RUN, ASK, `${RUN}; Start-Sleep -Seconds 10; ${ASK} | Select-String 'Last Result'`, `schtasks //Run //TN ${T} && sleep 10 && schtasks //Query //TN ${T} //V //FO LIST | grep "Last Result"`, `powershell -NoProfile -Command "${RUN}; Start-Sleep 10; ${ASK}"`, `Start-ScheduledTask -TaskName '${T}'; Start-Sleep 10; (Get-ScheduledTaskInfo -TaskName '${T}').LastTaskResult`])
  for (const tool_name of ["Bash", "PowerShell"]) {
    const r = spawnSync(process.execPath, [path.join(PLUGIN, "hooks", "guard.mjs")], { input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input: { command } }), encoding: "utf8" });
    console.log(`  ${r.status === 0 && !r.stdout ? "allowed" : `NOT ALLOWED (${r.status}) ${one(r)}`} | ${tool_name} | ${command.slice(0, 100)}`);
  }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plain-"));
fs.writeFileSync(path.join(tmp, "npm.js"), 'const fs=require("fs");const d="node_modules/@huggingface/transformers";fs.mkdirSync(d,{recursive:true});fs.writeFileSync(d+"/package.json",\'{"name":"@huggingface/transformers","type":"module","main":"index.js"}\');fs.writeFileSync(d+"/index.js","export const pipeline = async () => async () => ({ data: [1, 0] });");');
fs.writeFileSync(path.join(tmp, "npm.cmd"), `@"${process.execPath}" "%~dp0npm.js"\r\n`);
const out = path.join(tmp, "out.txt");
fs.writeFileSync(path.join(tmp, "go.cmd"), `@"${process.execPath}" "${ME}" inside "${tmp}" > "${out}" 2>&1\r\n`);
console.log("\nAS AN ORDINARY USER (runas /trustlevel, the same rights a normal window has)");
console.log("  this window has admin rights:", spawnSync("net", ["session"]).status === 0);
console.log("  " + one(spawnSync("runas", ["/trustlevel:0x20000", path.join(tmp, "go.cmd")], { encoding: "utf8" })));
const text = () => (fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "");
for (let i = 0; i < 240 && !/END/.test(text()); i++) pause(500);
console.log(text().split(/\r?\n/).map((l) => "  " + l).join("\n"));
process.exit(/END/.test(text()) ? 0 : 1);
