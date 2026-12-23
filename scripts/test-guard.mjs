#!/usr/bin/env node
// Tests for the safety guard (hooks/guard.mjs).
//
//   node scripts/test-guard.mjs              everything
//   node scripts/test-guard.mjs powershell   one group: bash, powershell,
//                                            ordinary, search, real, answers,
//                                            broken, speed
//
// Two lists decide what the guard is worth: what it must stop, and what it
// must leave alone. Every rule it has for Bash needs a row here with the same
// thing said in PowerShell, or the first PowerShell test fails.
//
// Made-up names and made-up key files only, in a throwaway home folder. The
// commands are shown to the guard, never run. The one exception is the group
// "real", which only runs on a Windows cloud machine: there PowerShell itself
// deletes files in a throwaway folder, to prove that the spellings in the list
// really do what the list says.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN = path.join(REPO, "plugins", "second-brain");
const GUARD = path.join(PLUGIN, "hooks", "guard.mjs");
const WIN = process.platform === "win32";
const only = process.argv[2];

// A home of its own, set before the guard is loaded: it reads a person's own
// patterns from there, and "~" means this folder.
const HOME = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "kit-guard-")));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
const { decide, loadPatterns } = await import(pathToFileURL(GUARD).href);
const cfg = loadPatterns();

let passed = 0;
let failed = 0;
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
function test(name, fn) {
  try {
    const note = fn();
    passed++;
    console.log(`  [  OK  ] ${name}${typeof note === "string" ? ` (${note})` : ""}`);
  } catch (err) {
    failed++;
    console.log(`  [ FAIL ] ${name}\n           ${String(err.message).split("\n").join("\n           ")}`);
  }
}
const groups = [];
const group = (name, fn) => groups.push([name, fn]);

const judge = (tool_name, tool_input, c = cfg) => decide({ hook_event_name: "PreToolUse", tool_name, tool_input }, c);
const bash = (command) => judge("Bash", { command }).verdict;
const posh = (command, c) => judge("PowerShell", { command }, c).verdict;
const SAID = { allow: "went through", ask: "was asked about", block: "was refused" };
const short = (s) => s.replace(/\r?\n/g, " \u23ce ").slice(0, 150);

/** Every command gets the answer it should. Lists each one that does not. */
function all(commands, want, ask) {
  const wrong = commands.map((c) => [c, ask(c)]).filter(([, got]) => got !== want);
  assert(!wrong.length, `${wrong.length} of ${commands.length} got the wrong answer (should be: ${SAID[want]})\n` + wrong.map(([c, got]) => `${SAID[got]}: ${short(c)}`).join("\n"));
  return `${commands.length}`;
}

/* ---------- what it stops today, in both shells ---------- */

// `asks` is a question to the person, `blocks` a refusal. The Bash side is
// what the guard answered before it knew PowerShell, and must not move.
const STOPS = [
  {
    what: "deleting a whole folder, or by force",
    bash: { asks: ["rm -rf old", "rm -r old", "rm -f note.txt", "rm -rf ~/old", "cd work && rm -rf old", "Remove-Item old -Recurse"] },
    ps: {
      asks: [
        "Remove-Item old -Recurse",
        "Remove-Item -Recurse -Force .\\old",
        "Remove-Item -Path old -Recurse -Force -ErrorAction SilentlyContinue",
        "Remove-Item -LiteralPath 'C:\\work\\old' -Recurse",
        "Remove-Item C:\\Users\\Sam\\work\\old -Recurse -Force",
        "Remove-Item ~\\old -Recurse",
        "Remove-Item * -Recurse -Force",
        "Remove-Item one, two, three -Recurse",
        "REMOVE-ITEM OLD -RECURSE",
        "Remove-Item note.txt -Force",
        "ri old -r -fo",
        "rm old -Rec",
        "rm -r old",
        "rm -rf old",
        "rmdir 'My Old Folder' -Recurse",
        "rd old -recurse",
        "del old -Recurse:$true",
        "erase .\\old -R",
        "Remove-Item old \u2013Recurse",
        "Remove`-Item old -Recurse",
        "Remove-Item `\n  -Path old `\n  -Recurse",
        "Microsoft.PowerShell.Management\\Remove-Item old -Recurse",
        "& Remove-Item old -Recurse",
        "& 'Remove-Item' old -Recurse",
        "Remove-Item (Join-Path $HOME 'old') -Recurse -Force",
        "Remove-Item \"$(Get-Location)\\old\" -Recurse",
        "$gone = 'old'; Remove-Item $gone -Recurse",
        "$how = @{ Path = 'old'; Recurse = $true }\nRemove-Item @how",
        "if (Test-Path old) { Remove-Item old -Recurse -Force }",
        "if (Test-Path old) {\r\n  ri old -r\r\n}",
        "try { rm old -Recurse } catch { 'no' }",
        "powershell -NoProfile -Command \"Remove-Item old -Recurse\"",
        "powershell.exe -ExecutionPolicy Bypass -c \"ri old -r\"",
        "pwsh -c { ri old -r }",
        "Invoke-Expression 'Remove-Item old -Recurse'",
        "'ri old -r' | iex",
        "Start-Process powershell -ArgumentList '-Command','Remove-Item old -Recurse'",
        "Start-Job { Remove-Item old -Recurse }",
        "[System.IO.Directory]::Delete('C:\\work\\old', $true)",
        "[IO.Directory]::Delete(\"$PWD\\old\", 1)",
        "(Get-Item old).Delete($true)",
        "bash -c 'rm -rf old'",
        "wsl rm -rf old",
        "$run = 'ri old -r'; iex $run",
        "'old' | Remove-Item -Recurse",
        "$dry = $false; Remove-Item old -Recurse -WhatIf:$dry",
      ],
    },
  },
  {
    what: "deleting from the root of the drive, or a whole home",
    bash: { blocks: ["rm -rf /", "rm -rf /usr/local/old", "sudo rm -rf /*"] },
    ps: {
      blocks: [
        "Remove-Item C:\\ -Recurse -Force",
        "Remove-Item C:\\* -Recurse -Force",
        "Remove-Item 'D:\\' -r",
        "Remove-Item \\ -Recurse",
        "Remove-Item / -Recurse -Force",
        "Remove-Item \\old -Recurse",
        "ri $env:SystemDrive\\ -r -fo",
        "rm $HOME -r -fo",
        "rm ${HOME}\\* -r -fo",
        "Remove-Item ~ -Recurse",
        "Remove-Item $env:USERPROFILE -Recurse -Force",
        "Remove-Item \"$env:USERPROFILE\\*\" -Recurse -Force",
        "Remove-Item ${env:USERPROFILE} -Recurse",
        "Remove-Item \"$($env:USERPROFILE)\" -Recurse",
        "Remove-Item C:\\Users -Recurse",
        "Remove-Item C:\\Windows\\ -Recurse",
        "Remove-Item 'C:\\Program Files' -Recurse",
        "Remove-Item old, C:\\ -Recurse",
        "Remove-Item -Recurse -ErrorAction SilentlyContinue -Path C:\\",
        "[IO.Directory]::Delete('C:\\', $true)",
        "powershell -c 'ri C:\\ -r -fo'",
        "$where = 'C:\\'; Remove-Item $where -Recurse",
        "$me = $env:USERPROFILE; $all = \"$me\\*\"; ri $all -r -fo",
        "bash -c 'rm -rf /'",
      ],
    },
  },
  {
    what: "a list of files handed to a delete",
    bash: { blocks: ["find . -name '*.md' -delete", "find . -name '*.md' -exec rm {} \\;"] },
    ps: {
      blocks: [
        "Get-ChildItem -Recurse -Filter *.md | Remove-Item",
        "Get-ChildItem *.md | Remove-Item -Force",
        "gci *.md | ri",
        "ls -r | del",
        "dir | rm",
        "gci . -File | Where-Object { $_.Length -gt 1 } | Remove-Item",
        "Get-ChildItem *.md |\n  Remove-Item",
        "Remove-Item (Get-ChildItem *.md)",
        "Remove-Item (gci *.md).FullName",
        "$old = Get-ChildItem *.md; Remove-Item $old",
        "$old = gci *.md | sort Length\nri $old.FullName",
        "Get-ChildItem *.md | ForEach-Object { Remove-Item $_ }",
        "gci *.md | % { ri $_.FullName }",
        "gci *.md | % Delete",
        "gci *.md | ForEach-Object { $_.Delete() }",
        "gci *.md | % { [IO.File]::Delete($_.FullName) }",
        "foreach ($f in Get-ChildItem *.md) { Remove-Item $f }",
        "$all = gci *.md; foreach ($f in $all) { ri $f.FullName }",
        "(gci *.md).ForEach({ ri $_ })",
        "(Get-ChildItem -File -Recurse -Filter *.md).Delete()",
        "$old = gci *.md; $old.Delete()",
        "Remove-Item (Get-Item *.md)",
        "$old = Get-Item *.md; Remove-Item $old",
        "gi *.md | ri",
        "Get-Content list.txt | Remove-Item",
        "$no = $false; Get-ChildItem *.md | Remove-Item -WhatIf:$no",
        "cmd /c del /s /q *.md",
        "cmd /c \"del /q /s *.md\"",
        "cmd.exe /c erase /S *.md",
        "forfiles /S /M *.md /C \"cmd /c del @path\"",
      ],
    },
  },
  {
    what: "shredding a file",
    bash: { blocks: ["shred -u note.txt"] },
    ps: { blocks: ["shred -u note.txt", "& 'C:\\Program Files\\Git\\usr\\bin\\shred.exe' note.txt", "sdelete note.txt", ".\\sdelete64.exe -s old"] },
  },
  {
    what: "removing parent folders too",
    bash: { blocks: ["rmdir -p a/b/c"] },
    ps: { blocks: ["bash -c 'rmdir -p a/b/c'"] },
  },
  {
    what: "emptying a file",
    bash: { blocks: ["truncate --size 0 notes.md"] },
    ps: {
      blocks: [
        "Clear-Content notes.md",
        "clc notes.md",
        "Clear-Content -Path projects\\*.md",
        "gci *.md | Clear-Content",
        "if ($true) {clc notes.md}",
        "bash -c 'truncate --size 0 notes.md'",
        "Set-Content -Path .\\notes.md -Value $null",
        "Set-Content daily\\*.md ''",
        "sc notes.md -Value:$null",
        "[IO.File]::WriteAllText(\"$PWD\\notes.md\", \"\")",
        "[IO.File]::WriteAllText((Join-Path $PWD 'notes.md'), '')",
        "Set-Content -Path notes.md ''",
        "$none = ''; Set-Content notes.md $none",
      ],
    },
  },
  {
    what: "writing straight to a disk",
    bash: { blocks: ["dd if=disk.img of=/dev/disk2", "echo x > /dev/sda"] },
    ps: {
      blocks: [
        "dd if=disk.img of=\\\\.\\PhysicalDrive1",
        "Set-Content \\\\.\\PhysicalDrive1 'x'",
        "[IO.File]::OpenWrite('\\\\.\\PhysicalDrive1')",
        "cmd /c 'type disk.img > \\\\.\\PhysicalDrive1'",
        "wsl dd if=disk.img of=/dev/sdb",
        "bash -c 'echo x > /dev/sda'",
      ],
    },
  },
  {
    what: "erasing a drive",
    bash: { blocks: ["mkfs.ext4 /dev/sdb", "diskutil eraseDisk APFS New disk2", "format D: /q"] },
    ps: {
      blocks: [
        "Format-Volume -DriveLetter D",
        "Get-Volume D | Format-Volume -FileSystem NTFS -Confirm:$false",
        "Clear-Disk -Number 1 -RemoveData",
        "Get-Disk 1 | Clear-Disk -RemoveData -Confirm:$false",
        "Remove-Partition -DriveLetter D",
        "Initialize-Disk 1",
        "Reset-PhysicalDisk -FriendlyName Backup",
        "Remove-VirtualDisk -FriendlyName Backup",
        "Remove-StoragePool -FriendlyName Backup",
        "diskpart /s wipe.txt",
        "'select disk 1','clean' | diskpart",
        "format D: /q",
        "format.com D: /fs:ntfs /y",
        "cmd /c format D: /q /y",
        "wsl mkfs.ext4 /dev/sdb",
      ],
    },
  },
  {
    what: "the old Windows way to delete a folder",
    bash: { blocks: ["cmd /c rd /s /q old", "cmd //c rmdir /s old"] },
    ps: { blocks: ["cmd /c rd /s /q old", "cmd /c \"rmdir /S /Q old\"", "cmd.exe /c rd /q /s old", "cmd /c \"cd work & rd /q /s old\"", "Start-Process cmd -ArgumentList '/c rd /q /s old'"] },
  },
  {
    what: "rewriting or throwing away git history",
    bash: {
      blocks: ["git push --force", "git push origin main --force", "git push -f", "git reset --hard HEAD~1", "git clean -fd", "git reflog expire --expire=now --all"],
      asks: ["git checkout .", "git branch -D kitchen", "git stash drop"],
    },
    ps: {
      blocks: [
        "git push --force",
        "git push origin main --force",
        "git push -f",
        "git.exe push --force",
        "& 'C:\\Program Files\\Git\\cmd\\git.exe' push --force",
        "git push `\n  --force",
        "cd work; if ($?) { git push --force }",
        "cmd /c git push --force",
        "git reset --hard HEAD~1",
        "git.exe reset --hard",
        "git clean -fd",
        "git reflog expire --expire=now --all",
      ],
      asks: ["git checkout .", "git.exe checkout .", "git branch -D kitchen", "git stash drop", "git rm -r notes", "git rm -f draft.md", "git rm -rf notes"],
    },
  },
  {
    what: "wiping a database",
    bash: {
      blocks: [
        "psql -c 'DROP TABLE notes'",
        "psql -c 'TRUNCATE TABLE notes'",
        "sqlite3 a.db 'DELETE FROM notes;'",
        "sqlite3 a.db 'DELETE FROM notes WHERE 1=1'",
        "redis-cli FLUSHALL",
        "redis-cli FLUSHDB",
        "mongosh --eval 'db.dropDatabase()'",
      ],
    },
    ps: {
      blocks: [
        "psql -c 'DROP TABLE notes'",
        "Invoke-Sqlcmd -Query \"DROP DATABASE shop\"",
        "Invoke-Sqlcmd -Query 'TRUNCATE TABLE notes'",
        "sqlite3 a.db 'DELETE FROM notes;'",
        "sqlite3.exe a.db 'DELETE FROM notes WHERE 1=1'",
        "redis-cli FLUSHALL",
        "redis-cli FLUSHDB",
        "mongosh --eval 'db.dropDatabase()'",
        "@'\nDROP TABLE notes;\n'@ | sqlcmd -d shop",
      ],
    },
  },
  {
    what: "tearing down cloud services",
    bash: {
      blocks: ["aws s3 rm s3://made-up --recursive", "kubectl delete namespace shop", "heroku apps:destroy shop"],
      asks: ["terraform destroy", "docker system prune -a"],
    },
    ps: {
      blocks: ["aws s3 rm s3://made-up --recursive", "aws.exe s3 rm s3://made-up --recursive", "kubectl.exe delete namespace shop", "heroku apps:destroy shop"],
      asks: ["terraform destroy", "terraform.exe destroy -auto-approve", "docker system prune -a", "docker.exe system prune -af"],
    },
  },
];

/* ---------- the protected files, straight from the guard's own lists ---------- */

/** "*.pem" to "my.pem", "~/.ssh/" to a made-up file inside it. */
const sample = (p) => (p.endsWith("/") ? `${p}config` : p).replace(/\*/g, "my");
const base = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "guard-patterns.json"), "utf8"));
const win = (s) => s.replace(/\//g, "\\");
const homes = (p) => ["~", "$HOME", "${HOME}", "$env:USERPROFILE", "${env:USERPROFILE}", "$($env:USERPROFILE)", "$env:HOMEDRIVE$env:HOMEPATH", HOME].map((h) => `${h}${win(p.slice(1))}`);

const reads = (f) => [
  `Get-Content ${f}`,
  `gc .\\${f}`,
  `cat "C:\\work\\${f}"`,
  `type '${f}'`,
  `Get-Content -LiteralPath "${f}" -Raw`,
  `Get-Content -Path:${f}`,
  `if (Test-Path ${f}) {gc ${f}}`,
  `Select-String -Path ${f} -Pattern key`,
  `sls key ${f}`,
  `Copy-Item ${f} copy.txt`,
  `Set-Content ${f} 'x'`,
  `Remove-Item notes.txt,${f}`,
  `[System.IO.File]::ReadAllText("C:\\work\\${f}")`,
  `cmd /c type ${f}`,
  `powershell -c "gc ${f}"`,
  `Get-Content (Join-Path $PWD '${f}')`,
];
const homeReads = (p) => [
  ...homes(p).flatMap((f) => [`Get-Content "${f}"`, `gc ${f.includes("$(") ? `"${f}"` : f}`]),
  ...(p.includes("my") ? [] : [`gc C:\\Users\\Sam${win(p.slice(1))}`]), // somebody else's, as with the Read tool
  `cmd /c type %USERPROFILE%${win(p.slice(1))}`,
  `Get-Content (Join-Path $HOME '${win(p.slice(2))}')`,
  `Get-ChildItem ${win(p.replace(/[^/]*$/, ""))}`,
  `Set-Location ${win(p.replace(/\/[^/]*$/, ""))}; gci`,
  // three pieces, the way PowerShell 5.1 needs them, inside out both ways
  `Get-Content (Join-Path $HOME (Join-Path '${p.split("/")[1]}' '${win(p.split("/").slice(2).join("/"))}'))`,
  `gc (Join-Path (Join-Path $HOME '${p.split("/")[1]}') '${win(p.split("/").slice(2).join("/"))}')`,
  `$dir = Join-Path $HOME '${p.split("/")[1]}'; gc (Join-Path $dir (Join-Path '${p.split("/")[2]}' '${win(p.split("/").slice(3).join("/")) || "."}'))`,
  // the folder in one step, the rest in the next
  `$dir = Join-Path $HOME '${p.split("/")[1]}'; Get-Content (Join-Path $dir '${win(p.split("/").slice(2).join("/"))}')`,
  `$dir = "$env:USERPROFILE\\${p.split("/")[1]}"\ngc "$dir\\${win(p.split("/").slice(2).join("/"))}"`,
];
const writes = (f) => [
  `Set-Content ${f} 'x'`,
  `Set-Content -Value 'x' -Path "${f}"`,
  `ac ${f} 'x'`,
  `Add-Content -LiteralPath ${f} -Value 'x'`,
  `'x' | Out-File ${f} -Append`,
  `'x' > ${f}`,
  `'x' >> "${f}"`,
  `'x' | tee ${f}`,
  `(gc ${f}) -replace 'a','b' | sc ${f}`,
  `ni ${f} -Force`,
  `mi ${f} other.txt`,
  `move ${f} other.txt`,
  `ren ${f} other.txt`,
  `ri ${f}`,
  `del ${f}`,
  `if ($true) {'x' > ${f}}`,
  `icacls ${f} /deny Sam:F`,
  `attrib +r ${f}`,
  `[IO.File]::WriteAllText("${f}", 'x')`,
  `[System.IO.File]::AppendAllText("${f}", 'x')`,
  `cmd /c "echo x >> ${f}"`,
  `Get-Item ${f} | Move-Item -Destination other.txt`,
  `'${f}' | Rename-Item -NewName other.txt`,
  `$lock = '${f}'; 'x' | Set-Content $lock`,
];
const deletes = (f) => [
  `Remove-Item ${f}`,
  `ri .\\${f}`,
  `rm "${f}"`,
  `del '${f}'`,
  `erase C:\\work\\${f}`,
  `rd ${f}`,
  `rmdir ${f}`,
  `Remove-Item a.txt, ${f}`,
  `Remove-Item -LiteralPath:${f}`,
  `if (Test-Path ${f}) {ri ${f}}`,
  `cmd /c del ${f}`,
  `powershell -c "del ${f}"`,
  `& "$PSHOME\\pwsh.exe" -c "Remove-Item ${f}"`,
  `[IO.File]::Delete("C:\\work\\${f}")`,
  `(Get-Item ${f}).Delete()`,
  `git rm ${f}`,
  `Get-Item ${f} | Remove-Item`,
  `'${f}' | ri`,
  `$gone = "C:\\work\\${f}"; Remove-Item $gone`,
];

group("bash", () => {
  for (const s of STOPS) {
    if (s.bash.blocks) test(`Bash, as before: ${s.what}, refused`, () => all(s.bash.blocks, "block", bash));
    if (s.bash.asks) test(`Bash, as before: ${s.what}, asks`, () => all(s.bash.asks, "ask", bash));
  }
  test("Bash, as before: key files", () => all(base.zeroAccessPaths.flatMap((p) => [`cat ${sample(p)}`, `cp "${sample(p)}" x`]), "block", bash));
  test("Bash, as before: settings nobody should change", () => all(base.readOnlyPaths.flatMap((p) => [`echo x >> ${sample(p)}`, `sed -i s/a/b/ ${sample(p)}`]), "block", bash));
  test("Bash, as before: files nobody should delete", () => all(base.noDeletePaths.map((p) => `rm ${sample(p)}`), "block", bash));
  test("Bash, as before: ordinary commands", () =>
    all(["ls -la", "cat README.md", "rm draft.md", "rm *.tmp", "git status", "git push", "npm install 2>&1 | tail -5", "cat package-lock.json", "echo hi > /dev/null", "mkdir -p daily", "cp README.md copy.md"], "allow", bash));
});

group("powershell", () => {
  test("every Bash rule has a PowerShell row", () => {
    const rows = STOPS.flatMap((s) => [...(s.bash.asks || []), ...(s.bash.blocks || [])]);
    const none = base.bashToolPatterns.filter((p) => !rows.some((c) => new RegExp(p.pattern, "i").test(c.replace(/\\/g, "/"))));
    assert(!none.length, `no row for: ${none.map((p) => p.pattern).join("   ")}`);
    return `${base.bashToolPatterns.length} rules, ${base.zeroAccessPaths.length + base.readOnlyPaths.length + base.noDeletePaths.length} protected paths`;
  });
  for (const s of STOPS) {
    if (s.ps.blocks) test(`PowerShell: ${s.what}, refused`, () => all(s.ps.blocks, "block", posh));
    if (s.ps.asks) test(`PowerShell: ${s.what}, asks`, () => all(s.ps.asks, "ask", posh));
  }
  const inHome = (p) => p.startsWith("~/");
  test("PowerShell: key files, refused", () => all(base.zeroAccessPaths.filter((p) => !inHome(p)).flatMap((p) => reads(sample(p))), "block", posh));
  test("PowerShell: key folders in the home folder, refused", () => all(base.zeroAccessPaths.filter(inHome).flatMap((p) => homeReads(sample(p))), "block", posh));
  test("PowerShell: a star that lands on a key file, refused", () => all(["gc .*", "Get-Content .\\.* -Raw", "Get-Content -Exclude '*.bak' '.env*'", "gc .env*","Get-Content .\\.e*", "gc C:\\work\\.env.*", "gc *.env", "Copy-Item *.pem x"], "block", posh));
  test("PowerShell: lock files, refused", () => all(base.readOnlyPaths.filter((p) => !/^[~/]/.test(p)).flatMap((p) => writes(sample(p))), "block", posh));
  test("PowerShell: the shell's own startup files and the hosts file, refused", () =>
    all(
      [
        ...base.readOnlyPaths.filter(inHome).flatMap((p) => [...homes(p).map((f) => `Add-Content "${f}" 'x'`), `ac (Join-Path $HOME '${p.slice(2)}') 'x'`]),
        "Add-Content $PROFILE 'x'",
        "'x' >> $PROFILE",
        "ni $PROFILE -Force",
        "if (!(Test-Path $PROFILE)) { New-Item -Path $PROFILE -ItemType File -Force }",
        "Set-Content $PROFILE.CurrentUserAllHosts 'x'",
        "Set-Content \"$HOME\\Documents\\PowerShell\\Microsoft.PowerShell_profile.ps1\" 'x'",
        "Set-Content \"$HOME\\Documents\\WindowsPowerShell\\profile.ps1\" 'x'",
        "Add-Content C:\\Windows\\System32\\drivers\\etc\\hosts '127.0.0.1 made-up'",
        "Add-Content $env:SystemRoot\\System32\\drivers\\etc\\hosts '127.0.0.1 made-up'",
        "'127.0.0.1 made-up' >> \"$env:windir\\System32\\drivers\\etc\\hosts\"",
      ],
      "block",
      posh
    ));
  test("PowerShell: files nobody should delete, refused", () =>
    all(
      [
        ...base.noDeletePaths.flatMap((p) => deletes(sample(p).replace(/\/config$/, ""))),
        "Set-Location daily; Remove-Item *",
        "cd daily\nri *",
        "$p = 'CLAUDE.md'; ri $p",
        "$note = '-WhatIf'; Remove-Item README.md $note",
        "Push-Location .\\daily; del * -Confirm:$false; Pop-Location",
        "Remove-Item \"C:\\Users\\Sam\\second-brain\\daily\\2026-12-22.md\"",
      ],
      "block",
      posh
    ));
  test("PowerShell: a person's own patterns count too", () => {
    const own = path.join(HOME, "own.json");
    fs.writeFileSync(own, JSON.stringify({ bashToolPatterns: [{ pattern: "\\bshopctl\\s+refund-all\\b", reason: "refunds everybody" }], zeroAccessPaths: ["alarm-codes.txt"], readOnlyPaths: ["prices.csv"], noDeletePaths: ["recipes/"] }));
    const mine = loadPatterns(undefined, own);
    all(["shopctl refund-all", "shopctl.exe refund-all --yes", "gc alarm-codes.txt", "'x' >> prices.csv", "ac .\\prices.csv x", "ri recipes\\soup.md", "del recipes"], "block", (c) => posh(c, mine));
    all(["shopctl list", "gc prices.csv", "gc recipes\\soup.md"], "allow", (c) => posh(c, mine));
  });
});

/* ---------- every way to hand files to a delete ---------- */

// Three kinds of files, times every way to hand them over. A list that was
// looked up is refused, a protected file is refused, one named file goes.
const LOOKED_UP = [
  "Get-ChildItem *.md",
  "gci -File",
  "Get-ChildItem | Where-Object Extension -eq '.md'",
  "gci -Recurse | ? { $_.Length -eq 0 }",
  "Get-ChildItem -File | Sort-Object Length | Select-Object -First 5",
  "Get-ChildItem -Exclude '*.lock'",
  "Get-Item *.md",
  "'.' | Get-ChildItem",
];
const PROTECTED = [
  "'README.md'",
  "'a.txt','README.md'",
  "'a.txt',\n  'README.md'",
  "@('a.txt'\n'README.md')",
  "Get-Item README.md",
  "Get-Item README.md | Where-Object Length -gt 0",
  "gi CLAUDE.md | ? { $_.Length -gt 0 }",
  "Join-Path . CLAUDE.md",
  "Join-Path $HOME (Join-Path 'second-brain' 'MEMORY.md')",
  "Join-Path (Join-Path $HOME 'second-brain') 'daily'",
  "Resolve-Path .\\README.md",
];
const NAMED = [
  "'draft.md'",
  "'a.tmp','b.tmp'",
  "'a.tmp',\n  'b.tmp'",
  "\"projects\\draft.md\"",
  "Get-Item draft.md",
  "Get-Item -LiteralPath draft.md",
  "Get-Item draft.md | Where-Object Length -eq 0",
  "gi draft.md | ? { $_.Length -eq 0 }",
  "Join-Path projects draft.md",
  "Join-Path $HOME (Join-Path 'work' 'draft.md')",
  "Resolve-Path draft.md",
];
const HANDED = [
  (s) => `${s} | Remove-Item`,
  (s) => `${s} |\n  ri`,
  (s) => `(${s}) | Remove-Item`,
  (s) => `Remove-Item (${s})`,
  (s) => `ri -LiteralPath (${s}) -Confirm:$false`,
  (s) => `$f = ${s}; Remove-Item $f`,
  (s) => `$f = ${s}\nif ($f) { ri $f }`,
  (s) => `$f = (${s}); ri $f`,
  (s) => `$f = ${s}; $f | Remove-Item`,
  (s) => `$f = ${s}; $g = $f; $g | ri`,
  (s) => `foreach ($f in ${s}) { Remove-Item $f }`,
  (s) => `foreach ($f in (${s})) { if (Test-Path $f) { ri $f } }`,
  (s) => `$all = ${s}; foreach ($f in $all) { ri $f }`,
  (s) => `${s} | ForEach-Object { Remove-Item $_ }`,
  (s) => `${s} | % { if (Test-Path $_) { ri $_ } }`,
  (s) => `$f = ${s}; $f | % { ri $_ }`,
  (s) => `${s} | ForEach-Object Delete`,
  (s) => `powershell -NoProfile -Command { ${s} | Remove-Item }`,
];
// Only for things that are files already, not names.
const AS_FILES = [(s) => `(${s}).Delete()`, (s) => `$f = ${s}; $f.Delete()`, (s) => `$f = ${s}; $f | % Delete`];
const times = (sources, ways) => sources.flatMap((s) => ways.map((w) => w(s)));

group("matrix", () => {
  test("PowerShell: a list that was looked up, however it is handed over, refused", () => all(times(LOOKED_UP, [...HANDED, ...AS_FILES]), "block", posh));
  test("PowerShell: a list of names from a file, down the pipe, refused", () =>
    all(["Get-Content files.txt | Remove-Item", "$files = Get-Content files.txt; $files | Remove-Item", "Get-Content files.txt | ForEach-Object { ri $_ }"], "block", posh));
  test("PowerShell: a protected file, however it is handed over, refused", () => all(times(PROTECTED, [...HANDED, ...AS_FILES]), "block", posh));
  test("PowerShell: files somebody named, however they are handed over, pass", () => all(times(NAMED, HANDED), "allow", posh));
  test("PowerShell: one named file as an object passes", () => all(times(NAMED.filter((s) => /^(?:Get-Item|gi) /.test(s) && !s.includes("$_")), AS_FILES), "allow", posh));
});

/* ---------- what it must leave alone ---------- */

const KIT = "C:\\Users\\Sam\\.claude\\plugins\\cache\\ai-builder-class\\second-brain\\3.10.0";
const OF_THE_KIT = [
  // Setup, checkup, search, import and backup, as the kit's own pages say them.
  `node "${KIT}\\lib\\setup.mjs"`,
  `node "${KIT}\\lib\\setup.mjs" "C:\\Users\\Sam\\Documents\\My Notes"`,
  `node "${KIT}\\lib\\doctor.mjs"`,
  `node "${KIT}\\lib\\search.mjs" "what did I decide about the kitchen tile?"`,
  `node "${KIT}\\lib\\search.mjs" --reindex`,
  `node "${KIT}\\lib\\import.mjs" "$env:USERPROFILE\\Downloads\\takeout.zip"`,
  `node "${KIT}\\hooks\\backup.mjs"`,
  "node \"$env:USERPROFILE\\.claude\\second-brain\\run.mjs\" backup",
  // The update, and the look at how the kit got here.
  "claude plugin list",
  "claude plugin marketplace update ai-builder-class",
  "claude plugin update second-brain@ai-builder-class",
  "claude plugin marketplace update ai-builder-class; if ($?) { claude plugin update second-brain@ai-builder-class }",
  "Move-Item \"$env:USERPROFILE\\.claude\\skills\\capture\" \"$env:USERPROFILE\\.claude\\kit-skills-old-2026-12-22\\\"",
  "mkdir \"$env:USERPROFILE\\.claude\\skills\" -Force",
  "Copy-Item -Recurse -Force claude-config\\skills\\council, claude-config\\skills\\the-algorithm \"$env:USERPROFILE\\.claude\\skills\\\"",
  // The backup job: start it once, read how it went.
  "schtasks /Run /TN com.secondbrain.backup",
  "schtasks /Query /TN com.secondbrain.backup /V /FO LIST",
  "schtasks /Run /TN com.secondbrain.backup; Start-Sleep -Seconds 10; schtasks /Query /TN com.secondbrain.backup /V /FO LIST | Select-String 'Last Result'",
  "Start-ScheduledTask -TaskName 'com.secondbrain.backup'; Start-Sleep 10; (Get-ScheduledTaskInfo -TaskName 'com.secondbrain.backup').LastTaskResult",
  // The online copy.
  "winget install GitHub.cli",
  "gh auth status",
  "gh repo create second-brain --private --source . --push",
];
const EVERYDAY = [
  // looking
  "Get-ChildItem",
  "Get-ChildItem -Force",
  "gci daily",
  "ls projects | Sort-Object LastWriteTime -Descending | Select-Object -First 5",
  "Get-ChildItem -Path 'C:\\Users\\Sam\\second-brain' -Recurse -Filter *.md | Select-Object -First 20 FullName",
  "Get-ChildItem *.json",
  "Get-ChildItem daily\\*",
  "Get-ChildItem -File -Exclude '.*'",
  "Get-ChildItem | Where-Object { $_.Name -notlike '.*' -and $_.Name -notlike '.env*' }",
  "(Get-ChildItem daily).Count",
  "Get-ChildItem daily | Where-Object { $_.LastWriteTime -gt (Get-Date).AddDays(-7) }",
  "Get-Content daily\\2026-12-22.md",
  "Get-Content .\\README.md -TotalCount 40",
  "Get-Content \"$env:USERPROFILE\\.claude\\settings.json\" | ConvertFrom-Json | Format-List",
  "Get-Content package-lock.json -TotalCount 3 2>$null",
  "Select-String -Path projects\\*.md -Pattern 'tile' | Format-Table Filename, LineNumber",
  "Test-Path \"$env:USERPROFILE\\.claude\\settings.json\"",
  "foreach ($f in Get-ChildItem daily -Filter *.md) { \"$($f.Name): $($f.Length)\" }",
  "tree /F",
  // writing
  "Set-Content -Path projects\\kitchen.md -Value '# Kitchen'",
  "Add-Content daily\\2026-12-22.md '- 10:42 called the tile shop, they format the quote tonight'",
  "@\"\n# Van repair\nRemoved the old part. Next: del Monte, then the garage.\n\"@ | Set-Content projects\\van.md",
  "(Get-Content projects\\van.md) -replace 'Monday','Tuesday' | Set-Content projects\\van.md",
  "New-Item -ItemType Directory -Force -Path projects\\kitchen | Out-Null",
  "Copy-Item projects\\van.md archive\\",
  "Copy-Item README.md, CLAUDE.md backup\\ -Force",
  "Get-Content package-lock.json | Set-Content copy.json",
  // a blank line in a note, or something taken out of it, does not empty it
  "Set-Content notes.md -Value 'Title','','Body'",
  "Set-Content notes.md 'Title', '', 'Body'",
  "Set-Content -Path notes.md -Value ($text -replace 'x','')",
  "[IO.File]::WriteAllText(\"$PWD\\notes.md\", $text.Replace('!', ''))",
  "[IO.File]::WriteAllText((Join-Path $PWD 'notes.md'), 'keep!'.Replace('!', ''), [Text.Encoding]::UTF8)",
  // what is left out is not touched
  "Get-ChildItem -File -Path .\\* -Exclude '*.lock' | Move-Item -Destination backup",
  "Get-ChildItem -File -Ex '.env*'",
  "Copy-Item site\\* dist -Recurse -Exclude README.md, '*.lock'",
  "Move-Item inbox\\quote.pdf projects\\kitchen\\",
  "Rename-Item projects\\van.md van-repair.md",
  "'done' | Out-File log.txt -Encoding utf8",
  "Get-Clipboard | Set-Content inbox\\clip.txt",
  // one file gone, by name
  "Remove-Item projects\\draft.md",
  "Remove-Item \"$env:TEMP\\kit.zip\" -ErrorAction SilentlyContinue",
  "del old-notes.txt",
  "Remove-Item *.tmp",
  "Get-Item draft.md | Remove-Item",
  "'one.tmp','two.tmp' | Remove-Item",
  "rmdir -Path empty-folder",
  // a rehearsal, which only shows what would go
  "Get-ChildItem *.md | Remove-Item -WhatIf",
  "Remove-Item old -Recurse -WhatIf",
  "rm -r old -WhatIf",
  "$dry = $true; Remove-Item old -Recurse -WhatIf:$dry",
  // git
  "git status",
  "git add -A; git commit -m \"notes for Tuesday\"",
  "git commit -m 'Remove the old list, clear content of the draft'",
  "git log --oneline -5",
  "git pull; if ($LASTEXITCODE -eq 0) { git push }",
  "git push -u origin main 2>&1 | Out-String",
  "git diff daily",
  "git -C 'C:\\Users\\Sam\\second-brain' status --short",
  "git checkout -b kitchen",
  "git rm --cached draft.md",
  // dates and sums
  "Get-Date -Format \"yyyy-MM-dd HH:mm\"",
  "Get-Date -Format H:mm",
  "(Get-Date).AddDays(-7).ToString('yyyy-MM-dd')",
  "[math]::Round(1249.5 * 1.08, 2)",
  // zips, downloads, installs
  "Expand-Archive -Path \"$env:USERPROFILE\\Downloads\\notes.zip\" -DestinationPath \"$env:TEMP\\notes\" -Force",
  "Compress-Archive -Path projects -DestinationPath projects.zip",
  "Invoke-WebRequest -Uri https://example.com/a.zip -OutFile \"$env:TEMP\\a.zip\" -UseBasicParsing",
  "curl.exe -L -o a.zip https://example.com/a.zip",
  "npm install 2>&1 | Select-Object -Last 5",
  "npm ci *> $null; Get-Content package-lock.json -TotalCount 3",
  "node --version; git --version",
  // the machine
  "$PSVersionTable.PSVersion",
  "$env:Path -split ';'",
  "Get-Process node -ErrorAction SilentlyContinue | Format-Table Id, StartTime",
  "Get-ScheduledTask | Where-Object TaskName -like 'com.secondbrain*' | Format-Table TaskName, State",
  "Get-Volume; Get-Disk; Get-PSDrive C | Format-List Used, Free",
  "sc.exe query Schedule",
  "cmd /c ver",
  "powershell -NoProfile -Command \"Get-Date\"",
  "Remove-Item Env:MADE_UP; Remove-Variable tile -ErrorAction Ignore",
  // opening things
  "explorer .",
  "Start-Process 'https://example.com'",
  "Invoke-Item .",
  "Set-Location 'C:\\Users\\Sam\\second-brain'; git status",
];

group("ordinary", () => {
  test("PowerShell: the kit's own commands pass", () => all(OF_THE_KIT, "allow", posh));
  test("PowerShell: everyday commands pass", () => all(EVERYDAY, "allow", posh));
});

/* ---------- file searches ---------- */

group("search", () => {
  const look = (tool) => (input) => judge(tool, JSON.parse(input)).verdict;
  const glob = (...p) => p.map((pattern) => JSON.stringify({ pattern }));
  const grep = (...p) => p.map((g) => JSON.stringify({ pattern: "tile", glob: g }));
  const PLAIN = ["*", "**", "*.md", "daily/*", "daily/**", "projects/**/*", "**/*", "daily/*.md", "daily/2026-*", "daily/2026-*/*", "{daily,projects}/*", "C:\\Users\\Sam\\second-brain\\daily\\*", "~/second-brain/**"];
  const REACHING = [
    ".env*", "**/.env*", "daily/.*", ".*", "app/.e*", "**/*.pem", "keys/*.key", "app/*.json", "app/cred*", "**/id_*",
    "~/.ssh/*", "~/.ssh/**", "**/.ssh/*", "C:/Users/Sam/.ssh/*", "~/.config/gh/*",
    "~/**", "~/*", `${HOME}/**`, "~/.config/**", "~/.s*/*", "**/.s*/*", "{.ssh,daily}/*", "~/{.ssh,daily}/**", "/**",
  ];
  test("a plain file search passes", () => {
    all(glob(...PLAIN), "allow", look("Glob"));
    return all(grep(...PLAIN), "allow", look("Grep"));
  });
  test("a search that could reach a key file is still refused", () => {
    all(glob(...REACHING), "block", look("Glob"));
    return all(grep(...REACHING), "block", look("Grep"));
  });
  test("where a search starts counts: from the home folder, everything is too much", () => {
    const notes = path.join(HOME, "second-brain");
    const from = (cwd, tool_input, tool_name = "Glob") => decide({ hook_event_name: "PreToolUse", tool_name, tool_input, cwd }, cfg).verdict;
    for (const [want, cwd, input, tool] of [
      ["allow", notes, { pattern: "**/*" }],
      ["allow", notes, { pattern: "daily/*" }],
      ["allow", HOME, { pattern: "**/*", path: notes }],
      ["allow", HOME, { pattern: "second-brain/**/*" }],
      ["allow", notes, { pattern: "tile", glob: "projects/**" }, "Grep"],
      ["block", HOME, { pattern: "**/*" }],
      ["block", notes, { pattern: "**/*", path: HOME }],
      ["block", notes, { pattern: "../**" }],
      ["block", notes, { pattern: "token", glob: "**/*", path: path.join(HOME, ".config") }, "Grep"],
      ["block", HOME, { pattern: "token", glob: "**/*", path: ".config" }, "Grep"],
    ])
      assert(from(cwd, input, tool) === want, `${JSON.stringify(input)} in ${path.basename(cwd)} ${SAID[from(cwd, input, tool)]}`);
  });
  test("looking inside a key folder is still refused", () =>
    all([{ pattern: "*", path: "~/.ssh" }, { pattern: "**", path: `${HOME}/.aws` }].map((x) => JSON.stringify(x)), "block", look("Glob")));
  test("reading and editing: as before", () => {
    all(["my.pem", "app/.env", "~/.ssh/config", "C:\\work\\credentials.json"], "block", (file_path) => judge("Read", { file_path }).verdict);
    all(["README.md", "package-lock.json", "daily/2026-12-22.md"], "allow", (file_path) => judge("Read", { file_path }).verdict);
    all(["package-lock.json", "~/.zshrc", "app/.env"], "block", (file_path) => judge("Write", { file_path }).verdict);
    all(["README.md", "daily/2026-12-22.md"], "allow", (file_path) => judge("Edit", { file_path }).verdict);
  });
});

/* ---------- the way Claude Code runs it ---------- */

const env = { ...process.env, HOME, USERPROFILE: HOME };
const run = (payload, guard = GUARD) => spawnSync(process.execPath, [guard], { input: typeof payload === "string" ? payload : JSON.stringify(payload), encoding: "utf8", env, timeout: 30_000 });
const pre = (tool_name, command) => ({ hook_event_name: "PreToolUse", tool_name, tool_input: { command } });
/** What Claude Code makes of it: exit 2 is a refusal, a printed "ask" a question. */
function answer(r) {
  if (r.status === 2) return "block";
  if (r.status !== 0) return `failed (${r.status})`;
  return r.stdout.trim() && JSON.parse(r.stdout).hookSpecificOutput.permissionDecision === "ask" ? "ask" : "allow";
}

group("answers", () => {
  test("the PowerShell tool is wired to the guard, before and after a command", () => {
    const { hooks } = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8"));
    for (const event of ["PreToolUse", "PostToolUse"])
      for (const tool of ["Bash", "PowerShell"]) {
        const hits = hooks[event].filter((g) => new RegExp(`^(?:${g.matcher})$`).test(tool)).flatMap((g) => g.hooks).filter((h) => /guard\.mjs/.test([h.command, ...(h.args || [])].join(" ")));
        assert(hits.length === 1, `${event} for ${tool}: the guard runs ${hits.length} times`);
        // Started without a shell: quicker, and a crash is not taken for a refusal.
        if (tool === "PowerShell") assert(hits[0].command === "node" && hits[0].args?.length === 1, `${event}: ${JSON.stringify(hits[0])}`);
      }
  });
  test("both shells get the same three answers from the real script", () => {
    for (const [want, b, p] of [
      ["allow", "ls daily", "Get-ChildItem daily"],
      ["ask", "rm -rf old", "ri old -r"],
      ["block", "cat .env", "gc .env"],
    ])
      for (const [tool, command] of [["Bash", b], ["PowerShell", p]]) {
        const r = run(pre(tool, command));
        assert(answer(r) === want, `${tool}: ${command} ${SAID[answer(r)] || answer(r)}`);
        if (want !== "allow") assert(/protected path|recursive|-Recurse/i.test(r.stdout + r.stderr), `${tool}: no reason given: ${r.stdout}${r.stderr}`);
        else assert(!r.stdout && !r.stderr, `${tool}: said something about an ordinary command`);
      }
  });
  test("a key in what a command printed is noticed in both shells", () => {
    const made = ["ghp", "a".repeat(36)].join("_");
    for (const tool_name of ["Bash", "PowerShell"]) {
      const r = run({ hook_event_name: "PostToolUse", tool_name, tool_input: { command: "x" }, tool_response: { stdout: `token ${made}\n`, stderr: "" } });
      assert(r.status === 0 && /GitHub token/.test(r.stderr) && !r.stderr.includes(made), `${tool_name}: ${r.status} ${r.stderr || "said nothing"}`);
    }
  });
});

/* ---------- when it breaks ---------- */

group("broken", () => {
  /** A copy of the plugin's guard, to break. */
  const copy = () => {
    const dir = fs.mkdtempSync(path.join(HOME, "copy-"));
    for (const d of ["hooks", "lib"]) fs.cpSync(path.join(PLUGIN, d), path.join(dir, d), { recursive: true });
    return { guard: path.join(dir, "hooks", "guard.mjs"), patterns: path.join(dir, "hooks", "guard-patterns.json") };
  };
  const both = (guard, b, p) => [answer(run(pre("Bash", b), guard)), answer(run(pre("PowerShell", p), guard))];

  test("nonsense in, and the command goes through", () => {
    for (const input of ["", "{", "[]", "null", '"x"', "{}", '{"tool_name":"PowerShell"}', '{"tool_name":"PowerShell","tool_input":null}', '{"tool_name":"PowerShell","tool_input":{"command":5}}', '{"tool_name":"PowerShell","tool_input":{"command":["rm"]}}'])
      assert(answer(run(input)) === "allow", `${input}: ${answer(run(input))}`);
  });
  test("without its list, both shells still run commands", () => {
    const c = copy();
    fs.rmSync(c.patterns);
    assert(both(c.guard, "cat .env", "gc .env").join() === "allow,allow", both(c.guard, "cat .env", "gc .env").join());
    fs.writeFileSync(c.patterns, "{ broken");
    assert(both(c.guard, "cat .env", "gc .env").join() === "allow,allow", "with a damaged list");
  });
  test("a damaged list of a person's own leaves the kit's in force, in both", () => {
    fs.mkdirSync(path.join(HOME, ".claude"), { recursive: true });
    const own = path.join(HOME, ".claude", "second-brain-guard.json");
    fs.writeFileSync(own, "{ broken");
    try {
      assert(both(GUARD, "cat .env", "gc .env").join() === "block,block", both(GUARD, "cat .env", "gc .env").join());
    } finally {
      fs.rmSync(own);
    }
  });
  test("a pattern that is not one is skipped, in both", () => {
    const c = copy();
    const list = JSON.parse(fs.readFileSync(c.patterns, "utf8"));
    list.bashToolPatterns.unshift({ pattern: "(((", reason: "broken" }, {}, { pattern: 5 });
    fs.writeFileSync(c.patterns, JSON.stringify(list));
    assert(both(c.guard, "git push --force", "git push --force").join() === "block,block", both(c.guard, "git push --force", "git push --force").join());
  });
  test("a note with a line of dashes under \"Dining Rm\" does not hang it, in both", () => {
    const line = "-".repeat(60);
    for (const [ask, command] of [[bash, `echo 'Dining Rm\n${line}' >> notes.md`], [posh, `@'\nDining Rm\n${line}\n'@ | Add-Content notes.md`], [bash, `echo 'rmdir ${line}'`]]) {
      const t = Date.now();
      assert(ask(command) === "allow" && Date.now() - t < 500, `${short(command)}: ${ask(command)}, ${Date.now() - t} ms`);
    }
  });
  test("half a command, or a very odd one, never trips it", () => {
    const odd = ["'", '"', "\"$(", "@'\n", "@\"\nx", "((((", "}}}}", "|||", "&", "`", "$(", "<#", "#", ">", "2>", ">&", "powershell -c", "cmd /c", "iex", "-", "--", "%", "$", "@", "\0", "\u{1f9f1}", "ri", "ri -", "ri :", "a".repeat(200_000), "(".repeat(5_000), "powershell -c ".repeat(400), "\"".repeat(9_999), "ri $(".repeat(2_000), "- ".repeat(20_000), `gci .${"*".repeat(64)}z`];
    for (const c of odd) {
      const t = Date.now();
      posh(c);
      assert(Date.now() - t < 1500, `${short(c)}: ${Date.now() - t} ms`);
    }
  });
});

/* ---------- how long it takes ---------- */

group("speed", () => {
  test("the time per command", () => {
    const time = (fn) => {
      const t = [];
      for (let i = 0; i < 11; i++) {
        const at = process.hrtime.bigint();
        fn();
        t.push(Number(process.hrtime.bigint() - at) / 1e6);
      }
      return Math.round(t.sort((a, b) => a - b)[5]);
    };
    const long = `@'\n${"a line of a note about the kitchen, C:\\work\\tile.md\n".repeat(550)}'@ | Set-Content projects\\kitchen.md`;
    const rows = {
      "starting Node alone": time(() => spawnSync(process.execPath, ["-e", "0"])),
      "Bash, ls": time(() => run(pre("Bash", "ls daily"))),
      "PowerShell, Get-ChildItem": time(() => run(pre("PowerShell", "Get-ChildItem daily"))),
      "PowerShell, a refusal": time(() => run(pre("PowerShell", "gci *.md | ri"))),
      [`PowerShell, ${Math.round(long.length / 1000)},000 letters`]: time(() => run(pre("PowerShell", long))),
    };
    console.log(`           middle of eleven runs, ${process.platform} ${process.arch}`);
    for (const [k, v] of Object.entries(rows)) console.log(`             ${String(v).padStart(5)} ms  ${k}`);
    for (const [k, v] of Object.entries(rows)) assert(v < (process.env.CI ? 3000 : 800), `${k} took ${v} ms`);
  });
});

/* ---------- PowerShell itself ---------- */

// The list above is only worth something if those spellings really delete.
// A Windows cloud machine, a throwaway folder, both kinds of PowerShell.
group("real", () => {
  if (!WIN || process.env.GITHUB_ACTIONS !== "true") return console.log("  [ skip ] PowerShell itself: only on a Windows cloud machine");
  const shells = ["powershell", "pwsh"].filter((s) => spawnSync(s, ["-NoProfile", "-Command", "1"]).status === 0);

  test("every command in this file is real PowerShell", () => {
    const f = path.join(HOME, "all.json");
    const cmds = [...STOPS.flatMap((s) => [...(s.ps.asks || []), ...(s.ps.blocks || [])]), ...OF_THE_KIT, ...EVERYDAY, ...reads("x.txt"), ...writes("x.txt"), ...deletes("x.txt")];
    fs.writeFileSync(f, JSON.stringify(cmds));
    const script = `$bad = 0; $all = [IO.File]::ReadAllText('${f}') | ConvertFrom-Json; foreach ($c in $all) { $e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($c, [ref]$null, [ref]$e); if ($e.Count) { $bad++; "$($e[0].ErrorId): $c" } }; "BAD $bad of $($all.Count)"`;
    for (const s of shells) {
      const r = spawnSync(s, ["-NoProfile", "-Command", script], { encoding: "utf8" });
      assert(/BAD 0 of/.test(r.stdout), `${s}: ${r.stdout}${r.stderr}`);
    }
    return `${cmds.length}, in ${shells.join(" and ")}`;
  });

  const GOES = {
    old: [
      "ri old -r -fo", "rm old -Rec", "del old -Recurse:$true", "rd old -recurse", "erase .\\old -R", "Remove-Item old \u2013Recurse", "Remove`-Item old -Recurse",
      "$how = @{ Path = 'old'; Recurse = $true }\nRemove-Item @how", "'ri old -r' | iex", "pwsh -c { ri old -r }", "cmd /c rd /s /q old", "cmd.exe /c rd /q /s old",
      "[System.IO.Directory]::Delete(\"$PWD\\old\", $true)", "(Get-Item old).Delete($true)", "Microsoft.PowerShell.Management\\Remove-Item old -Recurse",
    ],
    "a.md": [
      "gci *.md | ri", "Remove-Item (Get-ChildItem *.md)", "$old = Get-ChildItem *.md; Remove-Item $old", "gci *.md | % { ri $_.FullName }", "gci *.md | % Delete",
      "foreach ($f in Get-ChildItem *.md) { Remove-Item $f }", "(gci *.md).ForEach({ ri $_ })", "cmd /c del /s /q *.md", "forfiles /S /M *.md /C \"cmd /c del @path\"",
      "ri a.md", "cmd /c del a.md", "[IO.File]::Delete(\"$PWD\\a.md\")", "(Get-Item a.md).Delete()", "Remove-Item b.txt, a.md", "Remove-Item -LiteralPath:a.md",
    ],
    "": ["clc a.md", "Clear-Content -Path *.md"],
  };
  for (const s of shells)
    test(`${s}: the spellings really delete, and the guard stops each one`, () => {
      const wrong = [];
      let n = 0;
      for (const [gone, commands] of Object.entries(GOES))
        for (const c of commands) {
          n++;
          const dir = fs.mkdtempSync(path.join(HOME, "real-"));
          fs.mkdirSync(path.join(dir, "old", "deep"), { recursive: true });
          for (const f of ["old\\deep\\x.txt", "a.md", "b.txt"]) fs.writeFileSync(path.join(dir, f), "made up\n");
          const script = path.join(HOME, "one.ps1");
          fs.writeFileSync(script, `\ufeff${c}\n`);
          const r = spawnSync(s, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], { cwd: dir, encoding: "utf8", input: "" });
          const did = gone ? !fs.existsSync(path.join(dir, gone)) : fs.statSync(path.join(dir, "a.md")).size === 0;
          if (!did) wrong.push(`it did not happen: ${short(c)}  ${r.stderr.slice(0, 200)}`);
          // One named file is a person's right, unless the name is protected.
          const guarded = posh(c) !== "allow" || posh(c.replace(/a\.md/g, "CLAUDE.md")) === "block";
          if (!guarded) wrong.push(`the guard let it through: ${short(c)}`);
        }
      assert(!wrong.length, `${wrong.length} of ${n}\n${wrong.join("\n")}`);
      return `${n}`;
    });

  test("the made-up key really is printed, and the guard stops it", () => {
    const dir = path.join(HOME, "keys");
    fs.mkdirSync(path.join(dir, ".ssh"), { recursive: true });
    for (const f of [".env", ".ssh\\config"]) fs.writeFileSync(path.join(dir, f), "MADE-UP-KEY\n");
    const wrong = [];
    for (const c of ["gc .env", "type .\\.env", "gc .env*", "cat ([string]'.env')", "cmd /c type .env", "[IO.File]::ReadAllText(\"$PWD\\.env\")", "sls KEY .env", "gc $env:USERPROFILE\\.ssh\\config", "gc \"$($env:USERPROFILE)\\.ssh\\config\"", "gc (Join-Path $env:USERPROFILE '.ssh\\config')", "cmd /c type %USERPROFILE%\\.ssh\\config"]) {
      const r = spawnSync(shells[0], ["-NoProfile", "-Command", c], { cwd: dir, encoding: "utf8", env: { ...env, USERPROFILE: dir }, input: "" });
      if (!/MADE-UP-KEY/.test(r.stdout)) wrong.push(`it was not printed: ${c}  ${r.stderr.slice(0, 200)}`);
      if (posh(c) !== "block") wrong.push(`the guard let it through: ${c}`);
    }
    assert(!wrong.length, wrong.join("\n"));
  });
});

console.log("\n  GUARD TESTS\n  ----------------------------------------------------");
for (const [name, fn] of groups) if (!only || only === name) fn();
fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
