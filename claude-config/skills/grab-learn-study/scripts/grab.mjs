#!/usr/bin/env node
// Capture a source into a study folder, and measure what was captured.
// Part of the grab-learn-study skill. Node 18 or newer, nothing to install.
//
//   node grab.mjs <link, file or folder> <study folder> [--name <short-name>]
//   node grab.mjs measure <study folder>
//
// What it can read with nothing installed:
//   a web page            the page's own text, plus the raw page kept beside it
//   a PDF (link or file)  on a Mac, with the PDF reader built into macOS
//   a folder of files     text, markdown, captions, web pages, PDFs, and on a
//                         Mac Word and rich text files too
// What it reads when a free tool is there (never required):
//   a YouTube video       yt-dlp, for the video's captions
//   a PDF on Windows      pdftotext
//   a sound or video file whisper, for a transcript
//
// When it cannot read something here it says so and exits 3, with the plain
// way to do it instead (Claude reads it, or the person pastes it). Nothing is
// ever skipped quietly: every file it saw is in the manifest, read or not.
//
// Exit 0 done, 1 failed, 2 wrong usage, 3 needs the plain way (message says which).
//
// Sources are saved as .txt (or .vtt for captions) on purpose: the vault's
// search reads .md files, so questions land on the answer cards, not raw pages.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const SHELL_WORDS = 50;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";
const TEXT_EXT = new Set([".md", ".markdown", ".txt", ".text", ".csv", ".tsv", ".json", ".yaml", ".yml", ".log", ".xml"]);
const CAPTION_EXT = new Set([".srt", ".vtt"]);
const HTML_EXT = new Set([".html", ".htm"]);
const WORD_EXT = new Set([".doc", ".docx", ".rtf", ".odt", ".rtfd", ".webarchive"]);
const MEDIA_EXT = new Set([".mp3", ".m4a", ".wav", ".aac", ".ogg", ".flac", ".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"]);
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".tif", ".tiff", ".bmp"]);

export class NeedsPlainWay extends Error {}

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export function slugify(s, fallback = "source") {
  const out = String(s || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return out || fallback;
}

export function countWords(text) {
  const body = String(text)
    .replace(/^(NOTE )?(Source|Title|Captured|Read by|Kept):.*$/gim, "")
    .replace(/^WEBVTT.*$/gm, "")
    .replace(/^(?:\d+\s*\n)?[\d:.,]+ --> [\d:.,]+.*$/gm, "")
    .replace(/^=== page \d+ ===$/gm, "");
  return (body.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || []).length;
}

// ---------- web pages ----------

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", mdash: "-", ndash: "-", hellip: "...", copy: "©", reg: "®", trade: "™", middot: "·", bull: "•", deg: "°", frac12: "½", times: "×" };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try {
        return String.fromCodePoint(n);
      } catch {
        return m;
      }
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function region(html, tag) {
  const m = html.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*)</${tag}>`, "i"));
  return m ? m[1] : null;
}

/** The readable text of a page, keeping headings and list items. */
export function htmlToText(html) {
  let h = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|form|select)\b[\s\S]*?<\/\1>/gi, "");
  const title = decodeEntities((h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "").replace(/\s+/g, " ").trim();
  let body = null;
  let kept = "the whole page";
  for (const tag of ["main", "article"]) {
    const r = region(h, tag);
    if (r && countWords(r.replace(/<[^>]+>/g, " ")) >= 100) {
      body = r;
      kept = `the page's <${tag}> part (menus, header and footer left out; the raw page is kept)`;
      break;
    }
  }
  if (!body) {
    body = (region(h, "body") || h).replace(/<(nav|footer)\b[\s\S]*?<\/\1>/gi, "");
    kept = "the page body (menus and footer left out; the raw page is kept)";
  }
  const text = decodeEntities(
    body
      .replace(/<h([1-6])\b[^>]*>/gi, (_, n) => `\n\n${"#".repeat(Number(n))} `)
      .replace(/<\/h[1-6]>/gi, "\n\n")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<(br|hr)\b[^>]*>/gi, "\n")
      .replace(/<\/(p|div|section|ul|ol|table|tr|blockquote|pre|dl|dd|dt|figure|figcaption|header|aside)>/gi, "\n")
      .replace(/<(p|div|section|tr|blockquote|pre|dt)\b[^>]*>/gi, "\n")
      .replace(/<\/t[dh]>/gi, " | ")
      .replace(/<[^>]+>/g, "")
  )
    .split("\n")
    .map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/^-[ \t]*\n+(?=[^\s-])/gm, "- ")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^(- .*)\n\n(?=- )/gm, "$1\n")
    .trim();
  return { title, text, kept };
}

export function sameSiteLinks(html, base) {
  const out = new Set();
  const host = new URL(base).host;
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)/gi)) {
    try {
      const u = new URL(decodeEntities(m[1]), base);
      if (u.host === host && /^https?:$/.test(u.protocol) && u.href !== base) out.add(u.href.replace(/#.*$/, ""));
    } catch {
      // not a link
    }
  }
  return [...out];
}

// ---------- the log every capture writes, and the manifest built from it ----------

function logPath(corpus) {
  return path.join(corpus, "sources", "raw", "grab-log.json");
}
function readLog(corpus) {
  try {
    return JSON.parse(fs.readFileSync(logPath(corpus), "utf8"));
  } catch {
    return [];
  }
}
function addLog(corpus, entry) {
  const log = readLog(corpus).filter((e) => !(e.file && e.file === entry.file) && !(e.origin === entry.origin && !e.file && !entry.file));
  log.push({ ...entry, captured: today() });
  fs.mkdirSync(path.dirname(logPath(corpus)), { recursive: true });
  fs.writeFileSync(logPath(corpus), JSON.stringify(log, null, 2) + "\n");
}

function freeName(dir, base, ext) {
  let name = `${base}${ext}`;
  for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = `${base}-${i}${ext}`;
  return name;
}

function save(corpus, base, ext, text, entry, { overwrite = false } = {}) {
  const dir = path.join(corpus, "sources");
  fs.mkdirSync(dir, { recursive: true });
  const name = overwrite ? `${base}${ext}` : freeName(dir, base, ext);
  fs.writeFileSync(path.join(dir, name), text.endsWith("\n") ? text : text + "\n");
  const words = countWords(text);
  addLog(corpus, { ...entry, file: `sources/${name}`, words });
  return { file: path.join(dir, name), words };
}

function header(fields) {
  return Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join("\n") + "\n\n";
}

// ---------- each kind of source ----------

const which = (cmd) => {
  const r = spawnSync(process.platform === "win32" ? "where" : "which", [cmd], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : null;
};

async function fetchIt(url) {
  let r;
  try {
    r = await fetch(url, { headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" }, redirect: "follow" });
  } catch (e) {
    throw new Error(`could not reach ${url}: ${e.cause?.code || e.message}`);
  }
  if (!r.ok) {
    throw new NeedsPlainWay(
      `${url} answered ${r.status}. Some sites refuse programs. Plain way: use your own web page reading tool on it, ` +
        `or ask the person to open the page, select all of its text, copy it and paste it here; save that as sources/<name>.txt.`
    );
  }
  return r;
}

export function pdfText(file) {
  if (process.platform === "darwin") {
    const js =
      "ObjC.import('PDFKit');function run(a){var d=$.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(a[0]));" +
      "if(!d||d.isNil())return'';var o=[];for(var i=0;i<d.pageCount;i++){var s=d.pageAtIndex(i).string;" +
      "o.push('=== page '+(i+1)+' ===\\n'+(s.isNil()?'':ObjC.unwrap(s)));}return o.join('\\n\\n');}";
    const r = spawnSync("osascript", ["-l", "JavaScript", "-e", js, path.resolve(file)], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (r.status === 0 && r.stdout.trim()) return { text: r.stdout.replace(/\r/g, "\n").trimEnd(), how: "the PDF reader built into macOS" };
  }
  if (which("pdftotext")) {
    const r = spawnSync("pdftotext", [path.resolve(file), "-"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (r.status === 0) {
      const pages = r.stdout.split("\f").filter((p, i, a) => p.trim() || i < a.length - 1);
      return { text: pages.map((p, i) => `=== page ${i + 1} ===\n${p.trim()}`).join("\n\n"), how: "pdftotext" };
    }
  }
  return null;
}

async function grabPdf(src, corpus, name) {
  let file = src;
  let origin = src;
  if (/^https?:/i.test(src)) {
    const r = await fetchIt(src);
    fs.mkdirSync(path.join(corpus, "sources", "raw"), { recursive: true });
    file = path.join(corpus, "sources", "raw", `${name}.pdf`);
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }
  const got = pdfText(file);
  const rel = path.relative(corpus, file).split(path.sep).join("/");
  if (!got || countWords(got.text) < SHELL_WORDS) {
    addLog(corpus, { origin, method: "not read yet", note: got ? "the PDF has almost no text, it may be scanned pictures" : "no PDF reader here" });
    throw new NeedsPlainWay(
      `${got ? "This PDF has almost no text in it; it may be scanned pages." : "No PDF reader on this computer."} ` +
        `Plain way: read ${rel.startsWith("..") ? file : rel} yourself with your file reading tool, a few pages at a time, and write ` +
        `what each page says, word for word, to sources/${name}.txt, with a line "=== page N ===" before each page and the line ` +
        `"Read by: Claude, from the PDF" at the top. Better tool, free and optional: pdftotext (poppler).`
    );
  }
  return save(corpus, name, ".txt", header({ Source: origin, Captured: today(), "Read by": got.how }) + got.text, { origin, method: got.how });
}

async function grabPage(url, corpus, nameArg) {
  const r = await fetchIt(url);
  const type = r.headers.get("content-type") || "";
  if (/pdf/i.test(type) || /\.pdf($|\?)/i.test(new URL(url).pathname)) return grabPdf(url, corpus, nameArg || slugify(path.basename(new URL(url).pathname, ".pdf")));
  const html = await r.text();
  const { title, text, kept } = htmlToText(html);
  const name = nameArg || slugify(title || new URL(url).pathname, slugify(new URL(url).host));
  fs.mkdirSync(path.join(corpus, "sources", "raw"), { recursive: true });
  fs.writeFileSync(path.join(corpus, "sources", "raw", `${name}.html`), html);
  const links = sameSiteLinks(html, r.url || url);
  if (links.length) fs.writeFileSync(path.join(corpus, "sources", "raw", `${name}.links.txt`), links.join("\n") + "\n");
  if (countWords(text) < SHELL_WORDS) {
    addLog(corpus, { origin: url, method: "not read yet", note: "the page has almost no text without a browser" });
    throw new NeedsPlainWay(
      `${url} has almost no text until a browser runs it. Plain way: use your own web page reading tool on it, or ask the ` +
        `person to open it, select all, copy and paste it here; save that as sources/${name}.txt.`
    );
  }
  const out = save(corpus, name, ".txt", header({ Source: r.url || url, Title: title, Captured: today(), Kept: kept }) + text, {
    origin: r.url || url,
    method: "web page, read by grab.mjs",
  });
  return { ...out, links };
}

/** YouTube automatic captions repeat each line as it scrolls; keep each line once. */
export function cleanVtt(vtt) {
  const out = ["WEBVTT", ""];
  let last = "";
  for (const block of vtt.replace(/\r/g, "").split(/\n\n+/)) {
    const lines = block.split("\n");
    const t = lines.findIndex((l) => l.includes("-->"));
    if (t < 0) continue;
    const time = lines[t].replace(/\s+(align|position|line|size):\S+/g, "");
    const text = lines
      .slice(t + 1)
      .map((l) => decodeEntities(l.replace(/<[^>]+>/g, "")).trim())
      .filter((l) => l && l !== last);
    if (!text.length) continue;
    last = text[text.length - 1];
    out.push(time, ...text, "");
  }
  return out.join("\n");
}

const YT = /^(https?:\/\/)?(www\.|m\.)?(youtube\.com\/(watch|shorts|live)|youtu\.be\/)/i;

async function grabYouTube(url, corpus, nameArg) {
  if (!which("yt-dlp")) {
    addLog(corpus, { origin: url, method: "not read yet", note: "needs the transcript pasted, or yt-dlp" });
    throw new NeedsPlainWay(
      "YouTube does not hand captions to plain programs any more. Plain way: ask the person to open the video on YouTube, " +
        "click ...more under the title, then Show transcript, select the transcript text, copy it and paste it here. Save it, " +
        `timestamps and all, as sources/${nameArg || "video"}-transcript.txt with "Source: ${url}" as the first line. ` +
        "Better tool, free and optional: yt-dlp. With their yes you can install it, then run this again."
    );
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "grab-yt-"));
  try {
    const title = spawnSync("yt-dlp", ["--skip-download", "--print", "%(title)s", url], { encoding: "utf8" }).stdout.trim();
    const r = spawnSync(
      "yt-dlp",
      ["--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", "en,en-US,en-GB,en-orig", "--sub-format", "vtt", "-o", path.join(tmp, "v.%(ext)s"), url],
      { encoding: "utf8" }
    );
    const files = fs.readdirSync(tmp).filter((f) => f.endsWith(".vtt"));
    if (!files.length) {
      addLog(corpus, { origin: url, method: "not read yet", note: "the video has no English captions" });
      throw new NeedsPlainWay(
        `No English captions came back for ${url} (${(r.stderr || "").trim().split("\n").pop() || "none listed"}). ` +
          "Plain way: the transcript panel on YouTube, pasted here. Better tool, free and optional: whisper, which makes a transcript from the sound."
      );
    }
    const pick = files.find((f) => /\.en\.vtt$/.test(f)) || files[0];
    const name = nameArg || slugify(title, "video");
    const vtt = cleanVtt(fs.readFileSync(path.join(tmp, pick), "utf8"));
    const body = `WEBVTT\n\nNOTE Source: ${url}\nNOTE Title: ${title}\nNOTE Captured: ${today()} by yt-dlp\n\n` + vtt.replace(/^WEBVTT\n\n/, "");
    return save(corpus, name, ".vtt", body, { origin: url, method: "YouTube captions, by yt-dlp" });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function grabMedia(file, corpus, name) {
  if (!which("whisper")) {
    addLog(corpus, { origin: file, method: "not read yet", note: "sound or video with no transcript" });
    throw new NeedsPlainWay(
      `${path.basename(file)} is sound or video. Plain way: ask for its transcript or captions file and add that instead. ` +
        "Better tool, free and optional: whisper, which writes a transcript on this computer."
    );
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "grab-whisper-"));
  try {
    const r = spawnSync("whisper", [file, "--model", "base", "--output_format", "vtt", "--output_dir", tmp], { encoding: "utf8" });
    const vtt = fs.readdirSync(tmp).find((f) => f.endsWith(".vtt"));
    if (r.status !== 0 || !vtt) throw new Error(`whisper failed on ${file}: ${(r.stderr || "").trim().split("\n").pop()}`);
    const text = fs.readFileSync(path.join(tmp, vtt), "utf8").replace(/^WEBVTT\s*/, "");
    return save(corpus, name, ".vtt", `WEBVTT\n\nNOTE Source: ${file}\nNOTE Captured: ${today()} by whisper\n\n${text}`, { origin: file, method: "transcribed by whisper" });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile()) out.push(p);
  }
  return out.sort();
}

async function grabFile(file, corpus, name, { quiet = false } = {}) {
  const ext = path.extname(file).toLowerCase();
  const origin = file;
  if (TEXT_EXT.has(ext)) {
    const raw = fs.readFileSync(file, "utf8");
    return save(corpus, name, ".txt", header({ Source: origin, Captured: today() }) + raw, { origin, method: "copied as is" });
  }
  if (CAPTION_EXT.has(ext)) {
    const raw = fs.readFileSync(file, "utf8");
    return save(corpus, name, ext, raw, { origin, method: "captions, copied as is" });
  }
  if (HTML_EXT.has(ext)) {
    const { title, text, kept } = htmlToText(fs.readFileSync(file, "utf8"));
    return save(corpus, name, ".txt", header({ Source: origin, Title: title, Captured: today(), Kept: kept }) + text, { origin, method: "web page file, read by grab.mjs" });
  }
  if (ext === ".pdf") return grabPdf(file, corpus, name);
  if (WORD_EXT.has(ext) && process.platform === "darwin") {
    const r = spawnSync("textutil", ["-convert", "txt", "-stdout", file], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (r.status === 0) return save(corpus, name, ".txt", header({ Source: origin, Captured: today(), "Read by": "textutil, built into macOS" }) + r.stdout, { origin, method: "textutil, built into macOS" });
  }
  const why = WORD_EXT.has(ext)
    ? "a word processor file. Plain way: open it and save it as PDF or plain text, then add that"
    : MEDIA_EXT.has(ext)
      ? "sound or video. Plain way: add its transcript or captions file"
      : IMAGE_EXT.has(ext)
        ? "a picture. Plain way: Claude looks at it and writes down what it says, word for word"
        : "a kind of file this cannot read. Plain way: Claude opens it if it can, or it stays listed as not read";
  if (MEDIA_EXT.has(ext) && which("whisper")) return grabMedia(file, corpus, name);
  addLog(corpus, { origin, method: "not read yet", note: why });
  if (quiet) return null;
  throw new NeedsPlainWay(`${path.basename(file)} is ${why}.`);
}

async function grabFolder(dir, corpus) {
  const files = walk(dir);
  const done = [];
  const notRead = [];
  for (const f of files) {
    const rel = path.relative(dir, f);
    const name = slugify(rel.replace(/\.[^.\\/]+$/, "").split(path.sep).join("--"), "file");
    try {
      const r = await grabFile(f, corpus, name, { quiet: true });
      if (r) done.push(rel);
      else notRead.push(rel);
    } catch (e) {
      if (!(e instanceof NeedsPlainWay)) throw e;
      notRead.push(`${rel}: ${e.message}`);
    }
  }
  return { done, notRead, total: files.length };
}

// ---------- measure ----------

export function measure(corpus) {
  const srcDir = path.join(corpus, "sources");
  const log = readLog(corpus);
  const byFile = new Map(log.filter((e) => e.file).map((e) => [e.file, e]));
  const rows = [];
  const exts = new Map();
  const files = fs.existsSync(srcDir) ? walk(srcDir) : [];
  for (const f of files) {
    const rel = path.relative(corpus, f).split(path.sep).join("/");
    const ext = path.extname(f).toLowerCase() || "(none)";
    exts.set(ext, (exts.get(ext) || 0) + 1);
    if (rel.startsWith("sources/raw/")) continue;
    const words = countWords(fs.readFileSync(f, "utf8"));
    const e = byFile.get(rel) || {};
    rows.push({ file: rel, origin: e.origin || "added by hand", method: e.method || "added by hand", words, status: words < SHELL_WORDS ? "SHELL (almost empty)" : "content" });
  }
  const pending = log.filter((e) => !e.file);
  const total = rows.reduce((n, r) => n + r.words, 0);
  const shells = rows.filter((r) => r.status !== "content").length;
  const cell = (s) => String(s).replace(/\|/g, "\\|");
  const lines = [
    "---",
    `last_touched: ${today()}`,
    "generated: by grab.mjs measure, run it again after any capture. Do not edit by hand.",
    "---",
    "",
    "# Manifest: what was captured, measured",
    "",
    `- Captured files with text: ${rows.length - shells}, ${total.toLocaleString("en-US")} words in all`,
    `- Almost empty (fewer than ${SHELL_WORDS} words, a shell, not coverage): ${shells}`,
    `- Seen but not read yet: ${pending.length}`,
    `- Every kind of file in sources/, counted: ${[...exts].sort().map(([e, n]) => `${e} ${n}`).join(", ") || "none"}`,
    "",
    "| File | From | How it was read | Words | Status |",
    "|---|---|---|---|---|",
    ...rows.map((r) => `| \`${r.file}\` | ${cell(r.origin)} | ${cell(r.method)} | ${r.words} | ${r.status} |`),
    ...pending.map((e) => `| (not read) | ${cell(e.origin)} | ${cell(e.note || e.method)} | 0 | NOT READ |`),
    "",
  ];
  fs.writeFileSync(path.join(corpus, "manifest.md"), lines.join("\n"));
  return { files: rows.length, words: total, shells, pending: pending.length };
}

// ---------- the command ----------

export async function main(argv) {
  const args = [...argv];
  const ni = args.indexOf("--name");
  const name = ni >= 0 ? slugify(args.splice(ni, 2)[1]) : null;
  const [src, corpusArg] = args;
  if (!src || !corpusArg && src !== "measure") {
    console.log("Usage: node grab.mjs <link, file or folder> <study folder> [--name <short-name>]\n       node grab.mjs measure <study folder>");
    return 2;
  }
  if (src === "measure") {
    if (!corpusArg) return main([]);
    const m = measure(path.resolve(corpusArg));
    console.log(`Measured: ${m.files} files, ${m.words.toLocaleString("en-US")} words, ${m.shells} almost empty, ${m.pending} not read yet. Wrote manifest.md.`);
    return 0;
  }
  const corpus = path.resolve(corpusArg);
  fs.mkdirSync(path.join(corpus, "sources"), { recursive: true });
  try {
    if (/^https?:\/\//i.test(src) || YT.test(src)) {
      const url = /^https?:/i.test(src) ? src : `https://${src}`;
      const r = YT.test(url) ? await grabYouTube(url, corpus, name) : await grabPage(url, corpus, name);
      console.log(`Saved ${path.relative(corpus, r.file)}: ${r.words} words.`);
      if (r.links?.length) console.log(`The page links to ${r.links.length} more pages on the same site (list in sources/raw/). Ask before grabbing a whole site.`);
    } else if (fs.existsSync(src) && fs.statSync(src).isDirectory()) {
      const r = await grabFolder(path.resolve(src), corpus);
      console.log(`Folder: ${r.total} files seen, ${r.done.length} read, ${r.notRead.length} not read.`);
      for (const n of r.notRead) console.log(`  not read: ${n}`);
    } else if (fs.existsSync(src)) {
      const r = await grabFile(path.resolve(src), corpus, name || slugify(path.basename(src).replace(/\.[^.]+$/, ""), "file"));
      console.log(`Saved ${path.relative(corpus, r.file)}: ${r.words} words.`);
    } else {
      console.log(`Not a link, a file or a folder: ${src}`);
      return 2;
    }
    measure(corpus);
    return 0;
  } catch (e) {
    measure(corpus);
    if (e instanceof NeedsPlainWay) {
      console.log(`NEEDS THE PLAIN WAY: ${e.message}`);
      return 3;
    }
    console.log(`FAILED: ${e.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  process.exitCode = await main(process.argv.slice(2));
}
