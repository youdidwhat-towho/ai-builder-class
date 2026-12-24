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

/** A PDF with real text, one array of lines per page, built by hand so the test needs no files. */
function makePdf(...pages) {
  const n = pages.length;
  const objs = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Kids[${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}]/Count ${n}>>`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  pages.forEach((lines, i) => {
    const stream = lines.length ? `BT /F1 11 Tf 14 TL 50 760 Td ${lines.map((l) => `(${l}) Tj T*`).join(" ")} ET` : "";
    objs.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${5 + 2 * i} 0 R/Resources<</Font<</F1 3 0 R>>>>>>`);
    objs.push(`<</Length ${stream.length}>>\nstream\n${stream}\nendstream`);
  });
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
    assert(/\| sources\/store-water.txt \| .* \| content \|/.test(man), man);

    const missing = await run(GRAB, [`${base}/gone`, corpus]);
    assert(missing.status === 3 && /NEEDS THE PLAIN WAY: .*404.*paste/s.test(missing.out), missing.out);
    const empty = await run(GRAB, [`${base}/empty`, corpus, "--name", "app"]);
    assert(empty.status === 3 && /almost no text/.test(empty.out), empty.out);
    const man2 = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
    assert(/Seen but not read yet, or left out: 2/.test(man2) && /NOT READ/.test(man2), "both failed links must be listed:\n" + man2);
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
  assert(/\| sources\/week-2-talk.vtt \| .* SHELL/.test(man), "a two word caption file is not marked a shell:\n" + man);
  assert(!/secret/.test(man), "a hidden folder was read");
});

await test("a PDF: read with no tools on a Mac; elsewhere read or sent to the plain way, never dropped", async (dir) => {
  const lines = Array.from({ length: 12 }, (_, i) => `Line ${i} keeps one gallon of water per person per day`);
  const pdf = put(dir, "guide.pdf", makePdf(lines, []));
  const corpus = path.join(dir, "guide");
  const r = await run(GRAB, [pdf, corpus]);
  if (process.platform === "darwin") assert(r.status === 0, `the built-in Mac reader did not read it: ${r.out}`);
  if (r.status === 0) {
    const t = fs.readFileSync(path.join(corpus, "sources", "guide.txt"), "utf8");
    assert(t.includes("=== page 1 ===") && t.includes("Line 11 keeps one gallon"), t.slice(0, 400));
    const man = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
    assert(/pages with no text .*: 2/.test(man), "a page with no text is not named:\n" + man);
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

/* ---------- from the second read (each one a finding that was real) ---------- */

await test("quote check: one good card does not carry a card with no quote", async (dir) => {
  quoteCorpus(dir);
  put(dir, "cards/good.md", '"Pick one accent colour" (`sources/lesson.txt`)\n');
  put(dir, "cards/bare.md", "# A card\n\n**Answer:** made up, with no source.\n");
  const r = await run(QUOTES, [dir]);
  assert(r.status === 1 && /NO QUOTE: cards[\\/]bare\.md/.test(r.out), r.out);
});

await test("quote check: a card cannot cite itself, another card, or a file outside sources/", async (dir) => {
  quoteCorpus(dir);
  put(dir, "cards/self.md", '"an invented sentence that appears only here" (`cards/self.md`)\n');
  put(dir, "elsewhere.txt", "an outside sentence that is real\n");
  put(dir, "cards/out.md", '"an outside sentence that is real" (`../elsewhere.txt`)\n');
  put(dir, "cards/abs.md", `"an outside sentence that is real" (\`${path.join(dir, "elsewhere.txt").replace(/\\/g, "/")}\`)\n`);
  const r = await run(QUOTES, [dir]);
  assert(r.status === 1 && (r.out.match(/NO SOURCE/g) || []).length === 3 && /0 of 3/.test(r.out), r.out);
});

await test("quote check: a number matches only as a whole number, and 4*5 is not 45", async (dir) => {
  put(dir, "sources/price.txt", "This costs 100 dollars. The ratio is 45 to one.\n");
  put(dir, "cards/a.md", '"This costs 10" (`sources/price.txt`)\n');
  put(dir, "cards/b.md", '"The ratio is 4*5" (`sources/price.txt`)\n');
  put(dir, "cards/c.md", '"..." (`sources/price.txt`)\n');
  let r = await run(QUOTES, [dir]);
  assert(r.status === 1 && /0 of 3/.test(r.out), `a wrong number passed:\n${r.out}`);
  put(dir, "cards/a.md", '"costs 100" (`sources/price.txt`)\n');
  put(dir, "cards/b.md", '"\u201cThe ratio is 45\u201d" is quoted in curly quotes: \u201cratio is 45\u201d (`sources/price.txt`)\n');
  put(dir, "cards/c.md", '"100 dollars" `sources/price.txt`\n');
  r = await run(QUOTES, [dir]);
  assert(r.status === 0, `short and curly quotes should pass:\n${r.out}`);
});

await test("quote check: a pasted YouTube transcript's times do not break a quote, and a plain file name means sources/", async (dir) => {
  put(dir, "sources/talk-transcript.txt", "Source: https://www.youtube.com/watch?v=abc\n\n0:03\nkeep one gallon of water\n0:07\nper person per day\n1:02:10\nfor three days\n");
  put(dir, "cards/a.md", '"keep one gallon of water per person per day" (`talk-transcript.txt @ 0:03`)\n');
  const r = await run(QUOTES, [dir]);
  assert(r.status === 0, r.out);
});

// The rule for text that holds a key is tested on the build machine, not here: the public repo carries no key-shaped text.
await test("grab: a file whose name says it holds keys or passwords is never opened or copied", async (dir) => {
  const src = path.join(dir, "project");
  put(src, "notes.txt", `${words(60)}\n`);
  put(src, ".env", "API_KEY=abc123secret\n");
  put(src, "server.pem", "pretend-certificate-hunter3\n");
  put(src, "credentials.json", '{"password":"hunter2"}');
  const corpus = path.join(dir, "study");
  const r = await run(GRAB, [src, corpus]);
  assert(r.status === 0, r.out);
  const copied = fs.readdirSync(path.join(corpus, "sources")).filter((f) => f !== "raw");
  assert(copied.length === 1 && copied[0] === "notes.txt", `copied: ${copied.join(", ")}`);
  const everything = [...fs.readdirSync(path.join(corpus, "sources", "raw")).map((f) => fs.readFileSync(path.join(corpus, "sources", "raw", f), "utf8")), fs.readFileSync(path.join(corpus, "manifest.md"), "utf8")].join("\n");
  assert(!/abc123secret|hunter2|hunter3/.test(everything), "key content reached the study folder");
  assert((everything.match(/LEFT OUT/g) || []).length === 3, everything);
});

await test("grab: links keep no tokens, a plain text link is saved as it is, and a linked PDF is fetched once", async (dir) => {
  let pdfHits = 0;
  const pdf = makePdf(Array.from({ length: 8 }, (_, i) => `Line ${i} of the guide says to keep water for each person`));
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/llms.txt")) return res.writeHead(200, { "content-type": "text/plain" }), res.end(`# Docs\nA value < 5 and an upper bound > 0.\n${words(60)}\n`);
    if (req.url.startsWith("/guide.pdf")) {
      pdfHits++;
      if (pdfHits > 1) return res.writeHead(429).end();
      return res.writeHead(200, { "content-type": "application/pdf" }), res.end(pdf);
    }
    if (req.url.startsWith("/file.zip")) return res.writeHead(200, { "content-type": "application/zip" }), res.end("PK");
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const corpus = path.join(dir, "docs");
    let r = await run(GRAB, [`${base}/llms.txt?token=SECRET123&page=2`, corpus]);
    assert(r.status === 0, r.out);
    const t = fs.readFileSync(path.join(corpus, "sources", "llms.txt"), "utf8");
    assert(t.includes("A value < 5 and an upper bound > 0."), t.slice(0, 300));
    const all = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8") + t + fs.readFileSync(path.join(corpus, "sources", "raw", "grab-log.json"), "utf8");
    assert(!all.includes("SECRET123") && all.includes("token=REMOVED") && all.includes("page=2"), all);
    r = await run(GRAB, [`${base}/guide.pdf`, corpus]);
    assert(pdfHits === 1, `the PDF was fetched ${pdfHits} times`);
    assert(r.status === 0 || (process.platform !== "darwin" && r.status === 3), r.out);
    r = await run(GRAB, [`${base}/file.zip`, corpus]);
    assert(r.status === 3 && /application\/zip/.test(r.out), r.out);
  } finally {
    server.close();
  }
});

await test("grab: a Windows UTF-16 text file is read as text, and accents in an old file survive", async (dir) => {
  const src = path.join(dir, "in");
  const body = `Caf\u00e9 notes ${words(40)}`;
  put(src, "utf16.txt", "");
  fs.writeFileSync(path.join(src, "utf16.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, "utf16le")]));
  fs.writeFileSync(path.join(src, "old.txt"), Buffer.from(`Caf\xe9 costs \x8020 ${words(55)}`, "latin1"));
  const corpus = path.join(dir, "study");
  const r = await run(GRAB, [src, corpus]);
  assert(r.status === 0, r.out);
  const u = fs.readFileSync(path.join(corpus, "sources", "utf16.txt"), "utf8");
  assert(u.includes("Caf\u00e9 notes water0") && !u.includes("\u0000"), JSON.stringify(u.slice(0, 120)));
  assert(g.countWords(u) === 42, `counted ${g.countWords(u)}`);
  const o = fs.readFileSync(path.join(corpus, "sources", "old.txt"), "utf8");
  assert(o.includes("Caf\u00e9 costs \u20ac20"), JSON.stringify(o.slice(0, 120)));
});

await test("grab: capturing the same folder twice does not double it, and a study folder inside it is not read", async (dir) => {
  const src = path.join(dir, "course");
  put(src, "lesson-1.txt", `${words(70)}\n`);
  const corpus = path.join(src, "study");
  await run(GRAB, [src, corpus]);
  const r = await run(GRAB, [src, corpus]);
  assert(r.status === 0 && /1 files seen, 1 read/.test(r.out), r.out);
  const man = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
  assert(/Captured files with text: 1, 70 words/.test(man), man);
});

await test("grab: a pasted transcript clears the video's not read line; a captured file that goes missing is listed", async (dir) => {
  const corpus = path.join(dir, "video");
  const env = { ...process.env, PATH: path.join(dir, "empty-path"), Path: path.join(dir, "empty-path") };
  await run(GRAB, ["https://www.youtube.com/watch?v=abc123", corpus, "--name", "talk"], env);
  put(corpus, "sources/talk-transcript.txt", `Source: https://www.youtube.com/watch?v=abc123\n\n0:01\n${words(60)}\n`);
  await run(GRAB, ["measure", corpus]);
  let man = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
  assert(!/NOT READ/.test(man) && /talk-transcript.txt .* 60 \| content/.test(man), man);
  const notes = put(dir, "notes.txt", `${words(60)}\n`);
  await run(GRAB, [notes, corpus]);
  fs.rmSync(path.join(corpus, "sources", "notes.txt"));
  await run(GRAB, ["measure", corpus]);
  man = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
  assert(/MISSING/.test(man), man);
});

await test("grab: refuses to write through a link that leads out of the study folder", async (dir) => {
  const corpus = path.join(dir, "study");
  const outside = path.join(dir, "outside");
  fs.mkdirSync(corpus);
  fs.mkdirSync(outside);
  try {
    fs.symlinkSync(outside, path.join(corpus, "sources"), process.platform === "win32" ? "junction" : "dir");
  } catch {
    return; // this machine will not make links without extra rights; nothing to test
  }
  const notes = put(dir, "notes.txt", `${words(60)}\n`);
  const r = await run(GRAB, [notes, corpus]);
  assert(r.status === 1 && /link to somewhere else/.test(r.out), r.out);
  assert(!fs.readdirSync(outside).length, `wrote outside: ${fs.readdirSync(outside).join(", ")}`);
});

await test("grab: a tool sitting in the current folder is never run in place of an installed one", async (dir) => {
  const fake = put(dir, process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp", "#!/bin/sh\necho RAN > ran.txt\n");
  fs.chmodSync(fake, 0o755);
  const corpus = path.join(dir, "video");
  const r = await new Promise((resolve) => {
    const p = spawn(process.execPath, [GRAB, "https://youtu.be/abc", corpus], { cwd: dir, env: { ...process.env, PATH: ".", Path: "." } });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", (status) => resolve({ status, out }));
  });
  assert(r.status === 3 && /Show transcript/.test(r.out) && !fs.existsSync(path.join(dir, "ran.txt")), r.out);
});

await test("names: Windows' reserved file names are never used; times and a mid-text Title: line count right", () => {
  assert(g.slugify("CON") === "source-con" && g.slugify("aux") === "source-aux", g.slugify("CON"));
  const t = "Source: x\n\nSome intro text here\nTitle: The Real Heading\n0:03\nfive words are here now";
  assert(g.countWords(t) === 13, String(g.countWords(t)));
  assert(g.safeUrl("https://a.example/p?sig=abc&x=1") === "https://a.example/p?sig=REMOVED&x=1", g.safeUrl("https://a.example/p?sig=abc&x=1"));
});

/* ---------- from the second reader's re-read ---------- */

await test("quote check: a made-up short quote or a quote citing a file it cannot read fails the card", async (dir) => {
  quoteCorpus(dir);
  put(dir, "sources/raw/guide.pdf", "%PDF-1.4 not text");
  put(dir, "cards/mixed.md", '"Pick one accent colour" (`sources/lesson.txt`)\n"zq" (`sources/lesson.txt`)\n"for the action only" (`sources/raw/guide.pdf`)\n');
  const r = await run(QUOTES, [dir]);
  assert(r.status === 1 && /1 of 3/.test(r.out), r.out);
});

await test("quote check: sources/ that is a link to the cards cannot be cited", async (dir) => {
  put(dir, "cards/self.md", '"an invented sentence that appears only here" (`sources/self.md`)\n');
  try {
    fs.symlinkSync(path.join(dir, "cards"), path.join(dir, "sources"), process.platform === "win32" ? "junction" : "dir");
  } catch {
    return;
  }
  const r = await run(QUOTES, [dir]);
  assert(r.status === 1 && /sources\/ is a link/.test(r.out), r.out);
});

await test("quote check: 10 is not 10.95 or 10,000, and 2**3**4 is not 234", async (dir) => {
  put(dir, "sources/n.txt", "It costs 10.95 today. About 10,000 people came. The answer is 2**3**4 here.\n");
  put(dir, "cards/a.md", '"It costs 10" (`sources/n.txt`)\n');
  put(dir, "cards/b.md", '"About 10 people" (`sources/n.txt`)\n');
  put(dir, "cards/c.md", '"The answer is 234" (`sources/n.txt`)\n');
  let r = await run(QUOTES, [dir]);
  assert(r.status === 1 && /0 of 3/.test(r.out), r.out);
  put(dir, "cards/a.md", '"It costs 10.95 today" (`sources/n.txt`)\n');
  put(dir, "cards/b.md", '"About 10,000 people came" (`sources/n.txt`)\n');
  put(dir, "cards/c.md", '"The answer is 2**3**4 here" (`sources/n.txt`)\n');
  r = await run(QUOTES, [dir]);
  assert(r.status === 0, r.out);
});

await test("quote check: a time on its own line in an ordinary document cannot be skipped", async (dir) => {
  put(dir, "sources/minutes.txt", "The meeting starts at\n12:30\nin the main hall.\n");
  put(dir, "cards/a.md", '"The meeting starts at in the main hall" (`sources/minutes.txt`)\n');
  const r = await run(QUOTES, [dir]);
  assert(r.status === 1, r.out);
});

await test("grab: two links that differ only in a token stay two sources, a failed refresh keeps the good capture, a hand fix is never overwritten", async (dir) => {
  let up = true;
  const page = (n) => `<html><head><title>Guide</title></head><body><main><p>Page ${n}. ${words(120)}</p></main></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/g?code=A")) return res.writeHead(200, { "content-type": "text/html" }), res.end(page("A"));
    if (req.url.startsWith("/g?code=B")) return res.writeHead(200, { "content-type": "text/html" }), res.end(page("B"));
    if (req.url.startsWith("/flaky")) return up ? (res.writeHead(200, { "content-type": "text/html" }), res.end(page("F"))) : res.writeHead(500).end();
    if (req.url.startsWith("/fake.txt")) return res.writeHead(200, { "content-type": "application/zip" }), res.end("PK\u0003\u0004");
    if (req.url.startsWith("/thin")) return res.writeHead(200, { "content-type": "text/html" }), res.end('<html><body><a href="/one">one</a><a href="/two">two</a></body></html>');
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const corpus = path.join(dir, "s");
    await run(GRAB, [`${base}/g?code=A#access_token=XYZ`, corpus]);
    await run(GRAB, [`${base}/g?code=B`, corpus]);
    const txt = fs.readdirSync(path.join(corpus, "sources")).filter((f) => f.endsWith(".txt"));
    assert(txt.length === 2, `token twins collapsed: ${txt.join(", ")}`);
    const man = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
    assert(!/XYZ|code=A|code=B/.test(man) && /code=REMOVED/.test(man), man);

    await run(GRAB, [`${base}/flaky`, corpus, "--name", "flaky"]);
    up = false;
    let r = await run(GRAB, [`${base}/flaky`, corpus, "--name", "flaky"]);
    assert(r.status === 3, r.out);
    let m = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
    assert(/\| sources\/flaky\.txt \| .*web page.*the last refresh failed/.test(m), m);
    up = true;
    await run(GRAB, [`${base}/flaky`, corpus, "--name", "flaky"]);
    m = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
    assert((m.match(/flaky/g) || []).length === 2 && !/refresh failed/.test(m), `doubled or stale:\n${m}`);

    const f = path.join(corpus, "sources", "flaky.txt");
    fs.appendFileSync(f, "A correction made by hand.\n");
    r = await run(GRAB, [`${base}/flaky`, corpus, "--name", "flaky"]);
    assert(r.status === 3 && /changed or added by hand/.test(r.out) && fs.readFileSync(f, "utf8").includes("A correction made by hand."), r.out);

    r = await run(GRAB, [`${base}/fake.txt`, corpus]);
    assert(r.status === 3 && /application\/zip/.test(r.out), r.out);
    r = await run(GRAB, [`${base}/thin`, corpus, "--name", "thin"]);
    assert(r.status === 3 && fs.existsSync(path.join(corpus, "sources", "raw", "thin.html")), r.out);
    assert(fs.readFileSync(path.join(corpus, "sources", "raw", "thin.links.txt"), "utf8").includes(`${base}/one`), "links of a thin page lost");
  } finally {
    server.close();
  }
});

await test("grab: a short note with a Source line does not clear a failed link; a hand-saved Source loses its token; a damaged log does not crash", async (dir) => {
  const corpus = path.join(dir, "s");
  await run(GRAB, ["http://127.0.0.1:9/gone", corpus]);
  put(corpus, "sources/biblio.txt", "Source: http://127.0.0.1:9/gone\n\nSeven words of a short bibliography.\n");
  put(corpus, "sources/pasted.txt", `Source: https://x.example/p?token=SECRET9\n\n${words(60)}\n`);
  let r = await run(GRAB, ["measure", corpus]);
  let man = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
  assert(/NOT READ/.test(man), `a short note cleared the failed link:\n${man}`);
  assert(!/SECRET9/.test(man), man);
  fs.writeFileSync(path.join(corpus, "sources", "raw", "grab-log.json"), "[null, 3, {\"origin\": \"x\"}]");
  r = await run(GRAB, ["measure", corpus]);
  assert(r.status === 0, r.out);
});

await test("grab: a file in a key folder is left out; repeating a folder through another path to it does not double it", async (dir) => {
  const src = path.join(dir, "home");
  put(src, ".config/gh/hosts.yml", "oauth_token: pretend\n");
  put(src, "notes.txt", `${words(60)}\n`);
  const corpus = path.join(dir, "study");
  let r = await run(GRAB, [path.join(src, ".config", "gh", "hosts.yml"), corpus]);
  assert(r.status === 3 && /left out/.test(r.out), r.out);
  await run(GRAB, [src, corpus]);
  try {
    fs.symlinkSync(src, path.join(dir, "alias"), process.platform === "win32" ? "junction" : "dir");
    r = await run(GRAB, [path.join(dir, "alias"), corpus]);
  } catch {
    // no links on this machine
  }
  const man = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
  assert(/Captured files with text: 1, 60 words/.test(man), man);
  assert(!fs.readdirSync(path.join(corpus, "sources")).some((f) => /hosts/.test(f)), "the key file was copied");
});

await test("grab: replacing a file keeps its permissions, and a damaged log in a linked folder is not touched", async (dir) => {
  if (process.platform === "win32") return;
  const corpus = path.join(dir, "s");
  const notes = put(dir, "notes.txt", `${words(60)}\n`);
  await run(GRAB, [notes, corpus]);
  fs.chmodSync(path.join(corpus, "manifest.md"), 0o600);
  await run(GRAB, ["measure", corpus]);
  assert((fs.statSync(path.join(corpus, "manifest.md")).mode & 0o777) === 0o600, "permissions changed");
  const outside = path.join(dir, "outside");
  put(outside, "grab-log.json", "{broken");
  const c2 = path.join(dir, "s2");
  fs.mkdirSync(path.join(c2, "sources"), { recursive: true });
  fs.symlinkSync(outside, path.join(c2, "sources", "raw"), "dir");
  const r = await run(GRAB, ["measure", c2]);
  assert(r.status === 1 && /link to somewhere else/.test(r.out), r.out);
  assert(fs.readFileSync(path.join(outside, "grab-log.json"), "utf8") === "{broken", "the outside file was renamed or changed");
});

await test("words: a real Title: line after the capture header still counts", () => {
  assert(g.countWords("Source: x\nCaptured: y\n\nTitle: The Real Heading of this\nmore words here") === 9, String(g.countWords("Source: x\nCaptured: y\n\nTitle: The Real Heading of this\nmore words here")));
});

/* ---------- from the third read ---------- */

await test("quote check: a file name with a space is checked, not skipped", async (dir) => {
  put(dir, "sources/Week 1.txt", "Water first, then food.\n");
  put(dir, "cards/a.md", '"Water first" (`sources/Week 1.txt`)\n"Food first, then water" (`Week 1.txt @ 0:10`)\n');
  const r = await run(QUOTES, [dir]);
  assert(r.status === 1 && /1 of 2/.test(r.out), r.out);
});

await test("quote check: whole numbers with punctuation after them pass; a fraction or a minus sign cannot be dropped", async (dir) => {
  put(dir, "sources/n.txt", "It costs 10. We expect 15, maybe more. Add 1/2 cup. A loss of -100 dollars.\n");
  put(dir, "cards/a.md", '"It costs 10" (`sources/n.txt`)\n"We expect 15" (`sources/n.txt`)\n');
  let r = await run(QUOTES, [dir]);
  assert(r.status === 0, r.out);
  put(dir, "cards/a.md", '"Add 1 cup" (`sources/n.txt`)\n"Add 1" (`sources/n.txt`)\n"100 dollars" (`sources/n.txt`)\n');
  r = await run(QUOTES, [dir]);
  assert(r.status === 1 && /0 of 3/.test(r.out), r.out);
});

await test("quote check: times are skipped in a file named as a transcript, never in a timetable", async (dir) => {
  put(dir, "sources/talk-transcript.txt", "0:01\nkeep one gallon\n0:04\nper person\n");
  put(dir, "sources/timetable.txt", "Doors open at\n9:00\nthen talks at\n9:30\nand lunch at\n12:30\nin the hall.\n");
  put(dir, "cards/a.md", '"keep one gallon per person" (`sources/talk-transcript.txt`)\n');
  put(dir, "cards/b.md", '"Doors open at then talks at" (`sources/timetable.txt`)\n');
  const r = await run(QUOTES, [dir]);
  assert(r.status === 1 && /1 of 2/.test(r.out) && /timetable/.test(r.out), r.out);
});

await test("grab: a pasted transcript with no blank line after Source: counts all its words and clears the video's line", async (dir) => {
  assert(g.countWords(`Source: https://x.example/v\n${words(60)}`) === 60, String(g.countWords(`Source: https://x.example/v\n${words(60)}`)));
  const corpus = path.join(dir, "v");
  const env = { ...process.env, PATH: path.join(dir, "empty-path"), Path: path.join(dir, "empty-path") };
  await run(GRAB, ["https://www.youtube.com/watch?v=zzz", corpus, "--name", "talk"], env);
  put(corpus, "sources/talk-transcript.txt", `Source: https://www.youtube.com/watch?v=zzz\n0:01\n${words(60)}\n`);
  await run(GRAB, ["measure", corpus]);
  const man = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
  assert(!/NOT READ/.test(man) && /\| 60 \| content/.test(man), man);
});

await test("grab: a refresh that fails leaves the last good page and its links; a thin page tried again keeps one name; generic downloads are looked at", async (dir) => {
  let mode = "good";
  const good = `<html><head><title>Guide</title></head><body><main><p>${words(120)}</p><a href="/next">next</a></main></body></html>`;
  const pdf = makePdf(Array.from({ length: 8 }, (_, i) => `Line ${i} of the guide says to keep water for each person`));
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/p")) return res.writeHead(200, { "content-type": "text/html" }), res.end(mode === "good" ? good : "<html><body>Loading...</body></html>");
    if (req.url.startsWith("/thin")) return res.writeHead(200, { "content-type": "text/html" }), res.end("<html><body>Loading...</body></html>");
    if (req.url.startsWith("/doc")) return res.writeHead(200, { "content-type": "application/octet-stream" }), res.end(pdf);
    if (req.url.startsWith("/notes.md")) return res.writeHead(200, { "content-type": "application/octet-stream" }), res.end(`# Notes\n${words(60)}\n`);
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const corpus = path.join(dir, "s");
    await run(GRAB, [`${base}/p`, corpus, "--name", "guide"]);
    mode = "loading";
    const r = await run(GRAB, [`${base}/p`, corpus, "--name", "guide"]);
    assert(r.status === 3 && /sources\/guide\.txt is already there and was kept/.test(r.out), r.out);
    assert(fs.readFileSync(path.join(corpus, "sources", "raw", "guide.html"), "utf8") === good, "the last good raw page was overwritten");
    assert(fs.readFileSync(path.join(corpus, "sources", "raw", "guide.links.txt"), "utf8").includes("/next"), "links emptied");
    for (let i = 0; i < 3; i++) await run(GRAB, [`${base}/thin`, corpus]);
    const thin = fs.readdirSync(path.join(corpus, "sources", "raw")).filter((f) => f.endsWith(".html") && f !== "guide.html");
    assert(thin.length === 1, `thin page files: ${thin.join(", ")}`);
    let r2 = await run(GRAB, [`${base}/notes.md`, corpus]);
    assert(r2.status === 0, r2.out);
    r2 = await run(GRAB, [`${base}/doc`, corpus]);
    assert(r2.status === 0 || (process.platform !== "darwin" && r2.status === 3), r2.out);
  } finally {
    server.close();
  }
});

await test("grab: a failed link is not hidden by a different, captured link that looks the same once its token is removed", async (dir) => {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/g?code=good")) return res.writeHead(200, { "content-type": "text/html" }), res.end(`<html><body><main><p>${words(120)}</p></main></body></html>`);
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const corpus = path.join(dir, "s");
    await run(GRAB, [`${base}/g?code=good`, corpus]);
    await run(GRAB, [`${base}/g?code=bad`, corpus]);
    const man = fs.readFileSync(path.join(corpus, "manifest.md"), "utf8");
    assert(/not read yet, or left out: 1/.test(man) && /NOT READ/.test(man), man);
  } finally {
    server.close();
  }
});

/* ---------- from the fourth read ---------- */

await test("quote check: 5 cups is not .5 cups", async (dir) => {
  put(dir, "sources/r.txt", "Add .5 cups of milk.\n");
  put(dir, "cards/a.md", '"5 cups of milk" (`sources/r.txt`)\n');
  const r = await run(QUOTES, [dir]);
  assert(r.status === 1, r.out);
});

await test("grab: trying a thin page again after its text was pasted by hand never says to save over that file", async (dir) => {
  const server = http.createServer((req, res) => (res.writeHead(200, { "content-type": "text/html" }), res.end("<html><head><title>App</title></head><body>Loading...</body></html>")));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const corpus = path.join(dir, "s");
    await run(GRAB, [`${base}/app`, corpus, "--name", "app"]);
    put(corpus, "sources/app.txt", `Source: ${base}/app\n\n${words(80)}\n`);
    const r = await run(GRAB, [`${base}/app`, corpus, "--name", "app"]);
    assert(r.status === 3 && /sources\/app\.txt is already there and was kept/.test(r.out) && !/save that as sources\/app\.txt/.test(r.out), r.out);
    assert(fs.readFileSync(path.join(corpus, "sources", "app.txt"), "utf8").includes("water79"), "the pasted text changed");
  } finally {
    server.close();
  }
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

await test("before it starts, the skill says it runs with one AI and how much usage it takes, and the guide and cheat sheet say the same", () => {
  const load = "I don't know how big the load is, but I imagine it's decent";
  const skill = fs.readFileSync(path.join(SKILL, "SKILL.md"), "utf8");
  const docs = fs.readFileSync(path.join(ROOT, "docs", "grab-learn-study.md"), "utf8");
  const sheet = fs.readFileSync(path.join(ROOT, "docs", "cheat-sheet.md"), "utf8");
  for (const [name, t] of [["SKILL.md", skill], ["docs/grab-learn-study.md", docs], ["docs/cheat-sheet.md", sheet]]) {
    assert(t.includes(load), `${name} lacks his usage line`);
    assert(/one AI/.test(t) && /another AI set up/.test(t), `${name} does not say one AI, a second only if another is set up`);
  }
  const flat = (t) => t.replace(/\s+/g, " ");
  // The opening block: the skill body above its title, after the front matter. Checked on its own, not through the description.
  const body = skill.split(/^---$/m).slice(2).join("---");
  const opening = body.slice(0, body.indexOf("# Grab, learn, study"));
  const said = opening.split("\n").filter((l) => l.startsWith("> ") && l.length > 3).map((l) => l.slice(2).trim());
  assert(said.length === 2, `the opening should quote exactly two lines, found ${said.length}`);
  assert(said[0].startsWith("I'll do this with one AI") && /another AI set up on this computer/.test(said[0]), `readers line: ${said[0]}`);
  assert(said[1].startsWith(load), `usage line: ${said[1]}`);
  for (const line of said) {
    assert(!/\?/.test(line), `the opening asks a question: ${line}`);
    assert(!/\d|%|percent/i.test(line), `the opening gives a number: ${line}`);
    assert(!/missing|only one|just one|limited/i.test(line), `the opening makes one AI sound like a gap: ${line}`);
    assert(flat(docs).includes(line), `the guide does not say the same line: ${line}`);
  }
  assert(/without waiting\s+for an answer/.test(opening) && /plainly\s+huge/.test(opening), "the opening could stop the run to ask");
  // Started by a phrase, Claude loads the skill itself and goes straight to work, so the description has to carry the lines too.
  const description = (skill.match(/^description: (.*)$/m) || [])[1] || "";
  assert(description.includes(load) && /one AI/.test(description) && /set up on their computer/.test(description), "the description does not carry the two lines");
  assert(!/: /.test(description), "a colon and space would break the description's YAML");
  assert(/set up on your computer/.test(sheet), "the cheat sheet does not say on your computer");
  assert(!/fresh claude chat (reads|that reads|grades)/i.test(flat(skill + docs)), "a fresh Claude chat is still offered as a second reader");
  assert(!/no second reader checked it/i.test(flat(skill)), "the readers line still sounds like something is missing");
});

await test("the skill is listed wherever the kit lists its skills", () => {
  for (const f of ["README.md", "docs/cheat-sheet.md", "plugins/second-brain/skills/update-kit/SKILL.md"])
    assert(fs.readFileSync(path.join(ROOT, f), "utf8").includes("grab-learn-study") || fs.readFileSync(path.join(ROOT, f), "utf8").includes("grab learn study"), `${f} does not list it`);
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
