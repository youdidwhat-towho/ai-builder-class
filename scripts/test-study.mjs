#!/usr/bin/env node
// Tests for the grab-learn-study skill: capture, the manifest, and the quote
// check. No network and nothing to install: a web page comes from a small
// server on this machine, the PDF is made here, and every run happens in a
// throwaway folder.
//
//   node scripts/test-study.mjs
//
// Runs on every kind of machine the kit is sold for (see kit-checks.yml).

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = path.join(ROOT, "plugins", "second-brain", "skills", "grab-learn-study");
const GRAB = path.join(SKILL, "scripts", "grab.mjs");
const QUOTES = path.join(SKILL, "scripts", "check-quotes.mjs");
const g = await import(pathToFileURL(GRAB).href);

let passed = 0;
let failed = 0;
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
async function test(name, fn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kit-study-")));
  try {
    await fn(dir);
    passed++;
    console.log(`  [  OK  ] ${name}`);
  } catch (err) {
    failed++;
    console.log(`  [ FAIL ] ${name}\n           ${String(err.message).slice(0, 1500)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const put = (root, rel, text) => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  return f;
};
// A child process, never spawnSync: the test's own web server has to keep answering.
const run = (script, args, env = process.env) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, [script, ...args], { env });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (status) => resolve({ status, out }));
  });

const words = (n, w = "water") => Array.from({ length: n }, (_, i) => `${w}${i}`).join(" ");

const PAGE = `<!doctype html><html><head><title>Storing Water &amp; Food</title><script>var x = "SECRET SCRIPT TEXT";</script></head>
<body><nav><a href="/menu">Menu item nobody needs</a></nav>
<main><h1>Store water</h1><p>Keep one gallon per person per day for several days.</p>
<ul><li><a href="/food">Food</a></li><li>Replace it every six months.</li></ul>
<p>${words(120, "detail")}</p><a href="https://elsewhere.example/x">Other site</a></main>
<footer>Copyright footer</footer></body></html>`;

/** A one page PDF with real text, built by hand so the test needs no files. */
function makePdf(lines) {
  const stream = `BT /F1 11 Tf 14 TL 50 760 Td ${lines.map((l) => `(${l}) Tj T*`).join(" ")} ET`;
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let pdf = "%PDF-1.4\n";
  const at = [];
  objs.forEach((o, i) => {
    at.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

console.log("\n  STUDY TESTS (grab-learn-study)\n  ----------------------------------------------------");

await test("a web page keeps its words, headings and list items, and drops scripts and menus", async () => {
  const { title, text } = g.htmlToText(PAGE);
  assert(title === "Storing Water & Food", `title: ${title}`);
  assert(text.includes("# Store water"), "heading lost");
  assert(text.includes("- Replace it every six months."), "list item lost");
  assert(text.includes("one gallon per person per day"), "body lost");
  assert(!/SECRET SCRIPT|Menu item|Copyright footer/.test(text), `kept what it should drop:\n${text}`);
});

await test("a web page is grabbed from a link: text saved, raw page kept, same-site links listed, manifest written", async (dir) => {
  const server = http.createServer((req, res) => {
    if (req.url === "/page") return res.writeHead(200, { "content-type": "text/html" }), res.end(PAGE);
    if (req.url === "/empty") return res.writeHead(200, { "content-type": "text/html" }), res.end("<html><body><div id=app></div><script>x()</script></body></html>");
    res.writeHead(404).end("no");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const corpus = path.join(dir, "water");
    const r = await run(GRAB, [`${base}/page`, corpus, "--name", "Store Water"]);
    assert(r.status === 0, r.out);
    const saved = fs.readFileSync(path.join(corpus, "sources", "store-water.txt"), "utf8");
    assert(saved.startsWith(`Source: ${base}/page`), saved.slice(0, 200));
    assert(fs.existsSync(path.join(corpus, "sources", "raw", "store-water.html")), "raw page not kept");
    const links = fs.readFileSync(path.join(corpus, "sources", "raw", "store-water.links.txt"), "utf8");
    assert(links.includes(`${base}/food`) && !links.includes("elsewhere.example"), links);
    const man = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
    assert(/`sources\/store-water.txt` .* \| content \|/.test(man), man);

    const missing = await run(GRAB, [`${base}/gone`, corpus]);
    assert(missing.status === 3 && /NEEDS THE PLAIN WAY: .*404.*paste/s.test(missing.out), missing.out);
    const empty = await run(GRAB, [`${base}/empty`, corpus, "--name", "app"]);
    assert(empty.status === 3 && /almost no text/.test(empty.out), empty.out);
    const man2 = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
    assert(/Seen but not read yet: 1/.test(man2) && /NOT READ/.test(man2), man2);
  } finally {
    server.close();
  }
});

await test("a folder: every file is either read or listed as not read, and every kind is counted", async (dir) => {
  const src = path.join(dir, "notes");
  put(src, "intro.md", `# Intro\n${words(80)}\n`);
  put(src, "week 2/plan.txt", `${words(60, "plan")}\n`);
  put(src, "week 2/talk.vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello there\n");
  put(src, "photo.png", "not really a picture");
  put(src, ".hidden/secret.txt", "never read");
  const corpus = path.join(dir, "notes-study");
  const r = await run(GRAB, [src, corpus]);
  assert(r.status === 0, r.out);
  assert(/4 files seen, 3 read, 1 not read/.test(r.out), r.out);
  const files = fs.readdirSync(path.join(corpus, "sources")).sort();
  assert(files.includes("intro.txt") && files.includes("week-2-plan.txt") && files.includes("week-2-talk.vtt"), files.join(", "));
  const man = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
  assert(/photo\.png .*a picture/.test(man), man);
  assert(/`sources\/week-2-talk.vtt` .* SHELL/.test(man), "a two word caption file is not marked a shell:\n" + man);
  assert(!/secret/.test(man), "a hidden folder was read");
});

await test("a PDF: read with no tools on a Mac; elsewhere read or sent to the plain way, never dropped", async (dir) => {
  const lines = Array.from({ length: 12 }, (_, i) => `Line ${i} keeps one gallon of water per person per day`);
  const pdf = put(dir, "guide.pdf", makePdf(lines));
  const corpus = path.join(dir, "guide");
  const r = await run(GRAB, [pdf, corpus]);
  if (process.platform === "darwin") assert(r.status === 0, `the built-in Mac reader did not read it: ${r.out}`);
  if (r.status === 0) {
    const t = fs.readFileSync(path.join(corpus, "sources", "guide.txt"), "utf8");
    assert(t.includes("=== page 1 ===") && t.includes("Line 11 keeps one gallon"), t.slice(0, 400));
  } else {
    assert(r.status === 3 && /read .* yourself .*=== page N ===/s.test(r.out), r.out);
    assert(/NOT READ/.test(fs.readFileSync(path.join(corpus, "manifest.md"), "utf8")), "not listed as not read");
  }
});

await test("YouTube with no yt-dlp: says how to paste the transcript, and lists it as not read", async (dir) => {
  const env = { ...process.env, PATH: path.join(dir, "empty-path"), Path: path.join(dir, "empty-path") };
  const corpus = path.join(dir, "video");
  const r = await run(GRAB, ["https://www.youtube.com/watch?v=abc123", corpus, "--name", "talk"], env);
  assert(r.status === 3 && /Show transcript/.test(r.out) && /yt-dlp/.test(r.out), r.out);
  assert(/NOT READ/.test(fs.readFileSync(path.join(corpus, "manifest.md"), "utf8")), "not listed");
});

await test("automatic captions that repeat as they scroll are kept once each, with their times", () => {
  const vtt = "WEBVTT\nKind: captions\n\n00:00:01.000 --> 00:00:02.000 align:start position:0%\nkeep one gallon\n\n" +
    "00:00:02.000 --> 00:00:03.000 align:start position:0%\nkeep one gallon\nper<00:00:02.500><c> person</c>\n\n" +
    "00:00:03.000 --> 00:00:04.000\nper person\nper day\n";
  const out = g.cleanVtt(vtt);
  assert((out.match(/keep one gallon/g) || []).length === 1, out);
  assert(out.includes("00:00:02.000 --> 00:00:03.000\nper person"), out);
  assert(!/align:|<c>/.test(out), out);
});

await test("word counts leave out the capture header and caption times", () => {
  assert(g.countWords("Source: https://x.example\nCaptured: 2026-01-01\n\nthree real words") === 3, "header counted");
  assert(g.countWords("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\ntwo words\n") === 2, "times counted");
});

/* ---------- the quote check ---------- */

function quoteCorpus(dir) {
  put(dir, "sources/lesson.txt", "Intro.\n\nPick **one** accent colour \u2014 and use it\nfor  the action only. Then stop.\n");
  put(dir, "sources/call.vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nThat's the font you're\n\n00:00:03.000 --> 00:00:05.000\nreally looking at, friends.\n");
}
const quoteRun = async (dir, card) => {
  quoteCorpus(dir);
  put(dir, "cards/c.md", card);
  return run(QUOTES, [dir]);
};

await test("quote check: a quote with different spacing, dashes and bold still passes", async (dir) => {
  const r = await quoteRun(dir, '- "Pick one accent colour - and use it for the action only" (`sources/lesson.txt`)\n');
  assert(r.status === 0 && /1 of 1 quotes found/.test(r.out), r.out);
});

await test("quote check: a quote across two captions passes, with a curly apostrophe and a time", async (dir) => {
  const r = await quoteRun(dir, "- \"That\u2019s the font you\u2019re really looking at\" `sources/call.vtt:2`\n");
  assert(r.status === 0, r.out);
});

await test("quote check: words cut with ... pass only in the source's order", async (dir) => {
  let r = await quoteRun(dir, '"Pick one accent colour ... Then stop." (`sources/lesson.txt`)\n');
  assert(r.status === 0, r.out);
  r = await quoteRun(dir, '"Then stop. ... Pick one accent colour" (`sources/lesson.txt`)\n');
  assert(r.status === 1, r.out);
});

await test("quote check: a drifted quote fails and names the card", async (dir) => {
  const r = await quoteRun(dir, '"Pick two accent colours and use them for the action" (`sources/lesson.txt`)\n');
  assert(r.status === 1 && /NOT IN SOURCE: cards[\\/]c\.md/.test(r.out), r.out);
});

await test("quote check: a quote whose source file is missing fails", async (dir) => {
  const r = await quoteRun(dir, '"Pick one accent colour and use it" (`sources/gone.txt`)\n');
  assert(r.status === 1 && /NO SOURCE/.test(r.out), r.out);
});

await test("quote check: cards with no quotes at all do not pass", async (dir) => {
  const r = await quoteRun(dir, "# A card\n\n**Answer:** something with no source.\n");
  assert(r.status === 1 && /No quotes found/.test(r.out), r.out);
});

await test("quote check: reads cards, study files and the start page by itself", async (dir) => {
  quoteCorpus(dir);
  put(dir, "cards/a.md", '"for the action only. Then stop." `sources/lesson.txt`\n');
  put(dir, "study/questions.md", '"really looking at, friends" (`sources/call.vtt`)\n');
  put(dir, "START-HERE.md", '"Pick one accent colour" (`sources/lesson.txt`)\n');
  const r = await run(QUOTES, [dir]);
  assert(r.status === 0 && /3 of 3 quotes found/.test(r.out), r.out);
});

/* ---------- the skill's promises ---------- */

await test("the skill gives a plain way for every kind of source and says how many read it", () => {
  const t = fs.readFileSync(path.join(SKILL, "SKILL.md"), "utf8");
  for (const kind of ["A web page", "A PDF", "A YouTube video", "A folder of files", "Pasted text", "behind a login"])
    assert(t.includes(kind), `no row for "${kind}"`);
  assert(/Readers: one/.test(t), "no readers line");
  assert(/Never require a paid tool or a login/.test(t), "no rule against paid tools");
  assert(t.includes("scripts/grab.mjs") && t.includes("scripts/check-quotes.mjs"), "does not name its scripts");
  assert(!/\u2014/.test(t), "an em dash in the skill");
});

await test("the skill is listed wherever the kit lists its skills", () => {
  for (const f of ["README.md", "docs/cheat-sheet.md", "plugins/second-brain/skills/update-kit/SKILL.md"])
    assert(fs.readFileSync(path.join(ROOT, f), "utf8").includes("grab-learn-study") || fs.readFileSync(path.join(ROOT, f), "utf8").includes("grab learn study"), `${f} does not list it`);
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
