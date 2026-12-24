#!/usr/bin/env node
// Capture a source into a study folder, and measure what was captured.
// Part of the grab-learn-study skill. Node 18 or newer, nothing to install.
//
//   node grab.mjs <link, file or folder> <study folder> [--name <short-name>]
//   node grab.mjs measure <study folder>
//
// What it can read with nothing installed:
//   a web page            the page's own text, plus the raw page kept beside it
//   a plain text link     as it is (llms.txt, a .md or .txt file on the web)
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
// ever skipped quietly: every source it was given is in the manifest, read or
// not, and a captured file that later goes missing is listed as missing.
//
// Files that look like keys or passwords (.env, .pem, id_rsa, credentials.json
// and the like, or text holding a private key) are never copied: they are
// listed as left out, with no content.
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
const WIN = process.platform === "win32";

export class NeedsPlainWay extends Error {}

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/;
export function slugify(s, fallback = "source") {
  const out = String(s || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  if (!out) return fallback;
  return RESERVED.test(out) ? `source-${out}` : out;
}

/** Words of real content: not the capture header at the top, not caption or transcript times. */
export function countWords(text) {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length && /^(WEBVTT.*|NOTE (Source|Title|Captured|Read by|Kept):.*|(Source|Title|Captured|Read by|Kept): .*|\s*)$/.test(lines[i])) i++;
  const body = lines
    .slice(i)
    .join("\n")
    .replace(/^(?:\d+\s*\n)?[\d:.,]+ --> [\d:.,]+.*$/gm, "")
    .replace(/^\s*\d{1,2}(?::\d{2}){1,2}\s*$/gm, "")
    .replace(/^=== page \d+ ===$/gm, "");
  return (body.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || []).length;
}

/** A link with the parts that can work as a password (tokens, signatures, keys) taken out. */
export function safeUrl(u) {
  try {
    const url = new URL(u);
    url.username = "";
    url.password = "";
    for (const k of [...url.searchParams.keys()])
      if (/token|key|sig|signature|auth|session|passw|secret|code|access|expires|policy|credential|jwt/i.test(k)) url.searchParams.set(k, "REMOVED");
    return url.href;
  } catch {
    return String(u);
  }
}

// ---------- files that must never be copied ----------

const KEY_NAMES = [
  /^\.env(\..*)?$/i, /\.env$/i, /\.pem$/i, /\.key$/i, /\.p12$/i, /\.pfx$/i, /\.kdbx$/i, /\.keychain(-db)?$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, /adminsdk.*\.json$/i, /^service-account.*\.json$/i, /^client_secret.*\.json$/i,
  /^credentials(\..*)?$/i, /^token_cache\.json$/i, /^secrets?\.(ya?ml|json|txt)$/i, /^\.npmrc$/i, /^\.pypirc$/i, /^\.netrc$/i,
  /password/i, /passwd/i,
];
const KEY_TEXT = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bxox[abprs]-[A-Za-z0-9-]{10,}\b|\bsk-[A-Za-z0-9_-]{20,}\b|\bAIza[0-9A-Za-z_-]{35}\b/;
export const looksLikeKeyFile = (file) => KEY_NAMES.some((r) => r.test(path.basename(file)));
export const holdsAKey = (text) => KEY_TEXT.test(text);

// ---------- reading text files in whatever encoding Windows saved them in ----------

export function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf.subarray(2));
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return new TextDecoder("utf-8").decode(buf.subarray(3));
  const sample = buf.subarray(0, 4096);
  const zeros = sample.filter((b) => b === 0).length;
  if (sample.length > 8 && zeros > sample.length / 4) return new TextDecoder(sample[0] === 0 ? "utf-16be" : "utf-16le").decode(buf);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder("windows-1252").decode(buf);
    } catch {
      return new TextDecoder("latin1").decode(buf);
    }
  }
}
const readText = (file) => decodeText(fs.readFileSync(file));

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
  const h = html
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
      if (u.host === host && /^https?:$/.test(u.protocol) && u.href !== base) out.add(safeUrl(u.href.replace(/#.*$/, "")));
    } catch {
      // not a link
    }
  }
  return [...out];
}

// ---------- writing only inside the study folder ----------

/** A folder inside the study folder, made if missing; refuses one reached through a link. */
function safeDir(corpus, ...parts) {
  let at = corpus;
  fs.mkdirSync(corpus, { recursive: true });
  if (fs.lstatSync(corpus).isSymbolicLink()) throw new Error(`the study folder ${corpus} is a link to somewhere else; give a real folder`);
  for (const p of parts) {
    at = path.join(at, p);
    if (fs.existsSync(at) && fs.lstatSync(at).isSymbolicLink()) throw new Error(`${path.relative(corpus, at)} in the study folder is a link to somewhere else; refusing to write through it`);
    fs.mkdirSync(at, { recursive: true });
  }
  return at;
}
function safeWrite(file, data) {
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error(`${file} is a link to somewhere else; refusing to write through it`);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

// ---------- the log every capture writes, and the manifest built from it ----------

const logPath = (corpus) => path.join(corpus, "sources", "raw", "grab-log.json");
function readLog(corpus) {
  const p = logPath(corpus);
  if (!fs.existsSync(p)) return [];
  try {
    const log = JSON.parse(fs.readFileSync(p, "utf8"));
    if (Array.isArray(log)) return log;
  } catch {
    // fall through: keep the damaged log, start a new one, say so
  }
  const kept = `${p}.damaged-${Date.now()}`;
  fs.renameSync(p, kept);
  console.log(`WARNING: the capture log was damaged. Kept it as ${path.basename(kept)} and started a new one; run the captures again to list them.`);
  return [];
}
function writeLog(corpus, log) {
  safeDir(corpus, "sources", "raw");
  safeWrite(logPath(corpus), JSON.stringify(log, null, 2) + "\n");
}
/** One record per source: a new capture of the same source replaces its old record and its "not read" note. */
function addLog(corpus, entry) {
  const log = readLog(corpus).filter((e) => e.origin !== entry.origin && !(entry.file && e.file === entry.file));
  log.push({ ...entry, captured: today() });
  writeLog(corpus, log);
}
const knownFile = (corpus, origin) => readLog(corpus).find((e) => e.origin === origin && e.file)?.file;

function freeName(dir, base, exts) {
  for (let i = 1; ; i++) {
    const b = i === 1 ? base : `${base}-${i}`;
    if (!exts.some((e) => fs.existsSync(path.join(dir, `${b}${e}`)) || fs.existsSync(path.join(dir, "raw", `${b}${e}`)))) return b;
  }
}

/** The base name for a source: the same one again when this source was captured before. */
function nameFor(corpus, origin, wanted) {
  const prev = knownFile(corpus, origin);
  if (prev) return path.basename(prev).replace(/\.[^.]+$/, "");
  return freeName(path.join(corpus, "sources"), wanted, [".txt", ".vtt", ".srt", ".html", ".pdf", ".links.txt"]);
}

function save(corpus, base, ext, text, entry) {
  const dir = safeDir(corpus, "sources");
  const file = path.join(dir, `${base}${ext}`);
  safeWrite(file, text.endsWith("\n") ? text : text + "\n");
  const words = countWords(text);
  addLog(corpus, { ...entry, file: `sources/${base}${ext}`, words });
  return { file, words };
}

function header(fields) {
  return Object.entries(fields).map(([k, v]) => `${k}: ${String(v).replace(/\s+/g, " ")}`).join("\n") + "\n\n";
}

// ---------- optional tools, found only in real install folders ----------

/** The full path of a program, from the PATH's absolute folders only; never the current folder. */
export function findTool(name) {
  const exts = WIN ? [".exe", ".com"] : [""];
  const cwd = path.resolve(".");
  for (const dir of (process.env.PATH || process.env.Path || "").split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir) || path.resolve(dir) === cwd) continue;
    for (const e of exts) {
      const f = path.join(dir, name + e);
      try {
        if (fs.statSync(f).isFile() && (WIN || (fs.statSync(f).mode & 0o111))) return f;
      } catch {
        // not here
      }
    }
  }
  return null;
}
function runTool(file, args) {
  const r = spawnSync(file, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { ok: !r.error && r.status === 0, out: r.stdout || "", err: (r.error && r.error.message) || r.stderr || "" };
}

// ---------- each kind of source ----------

async function fetchIt(url) {
  let r;
  try {
    r = await fetch(url, { headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" }, redirect: "follow" });
  } catch (e) {
    throw new NeedsPlainWay(`could not reach the link (${e.cause?.code || e.message}). Plain way: check the link, or ask the person to copy the page text and paste it here.`);
  }
  if (!r.ok) {
    throw new NeedsPlainWay(
      `the link answered ${r.status}. Some sites refuse programs. Plain way: use your own web page reading tool on it, ` +
        `or ask the person to open the page, select all of its text, copy it and paste it here; save that in sources/ as a .txt file.`
    );
  }
  return r;
}

/** Text of each page of a PDF, or null when no reader is here. */
export function pdfPages(file) {
  if (process.platform === "darwin") {
    const js =
      "ObjC.import('PDFKit');function run(a){var d=$.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(a[0]));" +
      "if(!d||d.isNil())return'';var o=[];for(var i=0;i<d.pageCount;i++){var s=d.pageAtIndex(i).string;" +
      "o.push(s.isNil()?'':ObjC.unwrap(s));}return o.join('\\f');}";
    const r = runTool("/usr/bin/osascript", ["-l", "JavaScript", "-e", js, path.resolve(file)]);
    if (r.ok && r.out.trim()) return { pages: r.out.replace(/\r/g, "\n").replace(/\n$/, "").split("\f"), how: "the PDF reader built into macOS" };
  }
  const tool = findTool("pdftotext");
  if (tool) {
    const r = runTool(tool, [path.resolve(file), "-"]);
    if (r.ok) {
      const pages = r.out.split("\f");
      if (pages.length > 1 && !pages[pages.length - 1].trim()) pages.pop();
      return { pages, how: "pdftotext" };
    }
  }
  return null;
}

async function grabPdf(src, corpus, wanted, response) {
  const origin = /^https?:/i.test(src) ? safeUrl(src) : src;
  const name = nameFor(corpus, origin, wanted);
  let file = src;
  if (/^https?:/i.test(src)) {
    const r = response || (await fetchIt(src));
    file = path.join(safeDir(corpus, "sources", "raw"), `${name}.pdf`);
    safeWrite(file, Buffer.from(await r.arrayBuffer()));
  }
  const got = pdfPages(file);
  const text = got ? got.pages.map((p, i) => `=== page ${i + 1} ===\n${p.trim()}`).join("\n\n") : "";
  if (!got || countWords(text) < SHELL_WORDS) {
    addLog(corpus, { origin, method: "not read yet", note: got ? "the PDF has almost no text, it may be scanned pictures" : "no PDF reader on this computer" });
    throw new NeedsPlainWay(
      `${got ? "This PDF has almost no text in it; it may be scanned pages." : "No PDF reader on this computer."} ` +
        `Plain way: read the PDF yourself with your file reading tool, a few pages at a time, and write what each page says, ` +
        `word for word, to sources/${name}.txt, with a line "=== page N ===" before each page and "Read by: Claude, from the PDF" ` +
        `at the top. Better tool, free and optional: pdftotext.`
    );
  }
  const blank = got.pages.map((p, i) => (countWords(p) < 5 ? i + 1 : 0)).filter(Boolean);
  const note = blank.length ? `pages with no text (pictures? look at them): ${blank.join(", ")}` : undefined;
  return save(corpus, name, ".txt", header({ Source: origin, Captured: today(), "Read by": got.how }) + text, { origin, method: got.how, note });
}

async function grabPage(url, corpus, wanted) {
  const r = await fetchIt(url);
  const finalUrl = safeUrl(r.url || url);
  const origin = safeUrl(url);
  const type = (r.headers.get("content-type") || "").toLowerCase();
  const pathname = new URL(r.url || url).pathname;
  if (/pdf/.test(type) || /\.pdf$/i.test(pathname)) return grabPdf(url, corpus, wanted || slugify(path.basename(pathname, ".pdf")), r);
  if (/^text\/(plain|markdown|x-markdown)/.test(type) || /\.(txt|md|markdown)$/i.test(pathname)) {
    const text = decodeText(Buffer.from(await r.arrayBuffer()));
    const name = nameFor(corpus, origin, wanted || slugify(path.basename(pathname).replace(/\.[^.]+$/, ""), slugify(new URL(url).host)));
    return save(corpus, name, ".txt", header({ Source: finalUrl, Captured: today() }) + text, { origin, method: "plain text from the web, as it is" });
  }
  if (type && !/html|xml/.test(type)) {
    addLog(corpus, { origin, method: "not read yet", note: `a ${type.split(";")[0]} file, not a page` });
    throw new NeedsPlainWay(`the link is a ${type.split(";")[0]} file, not a page this can read. Plain way: download it and add it as a file, or describe what it is in the manifest.`);
  }
  const html = await r.text();
  const { title, text, kept } = htmlToText(html);
  const name = nameFor(corpus, origin, wanted || slugify(title || pathname, slugify(new URL(url).host)));
  if (countWords(text) < SHELL_WORDS) {
    addLog(corpus, { origin, method: "not read yet", note: "the page has almost no text without a browser" });
    throw new NeedsPlainWay(
      `the page has almost no text until a browser runs it. Plain way: use your own web page reading tool on it, or ask the ` +
        `person to open it, select all, copy and paste it here; save that as sources/${name}.txt.`
    );
  }
  const raw = safeDir(corpus, "sources", "raw");
  safeWrite(path.join(raw, `${name}.html`), html);
  const links = sameSiteLinks(html, r.url || url);
  if (links.length) safeWrite(path.join(raw, `${name}.links.txt`), links.join("\n") + "\n");
  const out = save(corpus, name, ".txt", header({ Source: finalUrl, Title: title, Captured: today(), Kept: kept }) + text, {
    origin,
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

async function grabYouTube(url, corpus, wanted) {
  const origin = safeUrl(url);
  const pasteName = `${wanted || "video"}-transcript`;
  const plain =
    "Plain way: ask the person to open the video on YouTube, click ...more under the title, then Show transcript, select " +
    `the transcript text, copy it and paste it here. Save it, timestamps and all, as sources/${pasteName}.txt with ` +
    `"Source: ${origin}" as the first line, then run measure.`;
  const tool = findTool("yt-dlp");
  if (!tool) {
    addLog(corpus, { origin, method: "not read yet", note: "needs the transcript pasted, or yt-dlp" });
    throw new NeedsPlainWay(`YouTube does not hand captions to plain programs any more. ${plain} Better tool, free and optional: yt-dlp. With their yes you can install it, then run this again.`);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "grab-yt-"));
  try {
    const title = runTool(tool, ["--skip-download", "--print", "%(title)s", url]).out.trim();
    const r = runTool(tool, ["--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", "en,en-US,en-GB,en-orig", "--sub-format", "vtt", "-o", path.join(tmp, "v.%(ext)s"), url]);
    const files = fs.readdirSync(tmp).filter((f) => f.endsWith(".vtt"));
    if (!files.length) {
      addLog(corpus, { origin, method: "not read yet", note: "no English captions came back" });
      throw new NeedsPlainWay(`No English captions came back (${r.err.trim().split("\n").pop() || "none listed"}). ${plain} Better tool, free and optional: whisper, which makes a transcript from the sound.`);
    }
    const pick = files.find((f) => /\.en\.vtt$/.test(f)) || files[0];
    const name = nameFor(corpus, origin, wanted || slugify(title, "video"));
    const vtt = cleanVtt(fs.readFileSync(path.join(tmp, pick), "utf8"));
    const body = `WEBVTT\n\nNOTE Source: ${origin}\nNOTE Title: ${title.replace(/\s+/g, " ")}\nNOTE Captured: ${today()} by yt-dlp\n\n` + vtt.replace(/^WEBVTT\n\n/, "");
    return save(corpus, name, ".vtt", body, { origin, method: "YouTube captions, by yt-dlp" });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function grabMedia(file, corpus, wanted) {
  const tool = findTool("whisper");
  const plain = `Plain way: ask for its transcript or captions file and add that instead.`;
  if (!tool) {
    addLog(corpus, { origin: file, method: "not read yet", note: "sound or video with no transcript" });
    throw new NeedsPlainWay(`${path.basename(file)} is sound or video. ${plain} Better tool, free and optional: whisper, which writes a transcript on this computer.`);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "grab-whisper-"));
  try {
    const r = runTool(tool, [file, "--model", "base", "--output_format", "vtt", "--output_dir", tmp]);
    const vtt = fs.readdirSync(tmp).find((f) => f.endsWith(".vtt"));
    if (!r.ok || !vtt) {
      addLog(corpus, { origin: file, method: "not read yet", note: "whisper could not transcribe it" });
      throw new NeedsPlainWay(`whisper could not transcribe ${path.basename(file)}. ${plain}`);
    }
    const text = fs.readFileSync(path.join(tmp, vtt), "utf8").replace(/^WEBVTT\s*/, "");
    return save(corpus, nameFor(corpus, file, wanted), ".vtt", `WEBVTT\n\nNOTE Source: ${file}\nNOTE Captured: ${today()} by whisper\n\n${text}`, { origin: file, method: "transcribed by whisper" });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function walk(dir, skip) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name === "node_modules") {
      if (e.isFile() && looksLikeKeyFile(e.name)) out.push(path.join(dir, e.name));
      continue;
    }
    const p = path.join(dir, e.name);
    if (skip && path.resolve(p) === skip) continue;
    if (e.isDirectory()) out.push(...walk(p, skip));
    else if (e.isFile()) out.push(p);
  }
  return out.sort();
}

async function grabFile(file, corpus, wanted, { quiet = false } = {}) {
  const ext = path.extname(file).toLowerCase();
  const origin = file;
  const leftOut = (note) => {
    addLog(corpus, { origin, method: "left out", note });
    if (quiet) return null;
    throw new NeedsPlainWay(`${path.basename(file)} was left out: ${note}.`);
  };
  if (looksLikeKeyFile(file)) return leftOut("its name says it holds keys or passwords, so it was not opened");
  const name = () => nameFor(corpus, origin, wanted);
  if (TEXT_EXT.has(ext) || CAPTION_EXT.has(ext) || HTML_EXT.has(ext)) {
    const raw = readText(file);
    if (holdsAKey(raw)) return leftOut("it holds something that looks like a private key or an access key, so it was not copied");
    if (CAPTION_EXT.has(ext)) return save(corpus, name(), ext, raw, { origin, method: "captions, copied as is" });
    if (HTML_EXT.has(ext)) {
      const { title, text, kept } = htmlToText(raw);
      return save(corpus, name(), ".txt", header({ Source: origin, Title: title, Captured: today(), Kept: kept }) + text, { origin, method: "web page file, read by grab.mjs" });
    }
    return save(corpus, name(), ".txt", header({ Source: origin, Captured: today() }) + raw, { origin, method: "copied as is" });
  }
  if (ext === ".pdf") return grabPdf(file, corpus, wanted);
  if (WORD_EXT.has(ext) && process.platform === "darwin") {
    const r = runTool("/usr/bin/textutil", ["-convert", "txt", "-stdout", file]);
    if (r.ok) {
      if (holdsAKey(r.out)) return leftOut("it holds something that looks like a private key or an access key, so it was not copied");
      return save(corpus, name(), ".txt", header({ Source: origin, Captured: today(), "Read by": "textutil, built into macOS" }) + r.out, { origin, method: "textutil, built into macOS" });
    }
  }
  if (MEDIA_EXT.has(ext) && findTool("whisper")) return grabMedia(file, corpus, wanted);
  const why = WORD_EXT.has(ext)
    ? "a word processor file. Plain way: open it and save it as PDF or plain text, then add that"
    : MEDIA_EXT.has(ext)
      ? "sound or video. Plain way: add its transcript or captions file"
      : IMAGE_EXT.has(ext)
        ? "a picture. Plain way: Claude looks at it and writes down what it says, word for word"
        : "a kind of file this cannot read. Plain way: Claude opens it if it can, or it stays listed as not read";
  addLog(corpus, { origin, method: "not read yet", note: why });
  if (quiet) return null;
  throw new NeedsPlainWay(`${path.basename(file)} is ${why}.`);
}

async function grabFolder(dir, corpus) {
  const files = walk(dir, path.resolve(corpus));
  const done = [];
  const notRead = [];
  for (const f of files) {
    const rel = path.relative(dir, f);
    const wanted = slugify(rel.replace(/\.[^.\\/]+$/, "").split(path.sep).join("--"), "file");
    try {
      const r = await grabFile(f, corpus, wanted, { quiet: true });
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

const cell = (s) => String(s ?? "").replace(/[\r\n]+/g, " ").replace(/[|`<>]/g, (c) => ({ "|": "\\|", "`": "'", "<": "&lt;", ">": "&gt;" })[c]);

export function measure(corpus) {
  const srcDir = path.join(corpus, "sources");
  const log = readLog(corpus);
  const byFile = new Map(log.filter((e) => e.file).map((e) => [e.file, e]));
  const rows = [];
  const exts = new Map();
  const files = fs.existsSync(srcDir) ? walk(srcDir) : [];
  const firstSource = new Map();
  for (const f of files) {
    const rel = path.relative(corpus, f).split(path.sep).join("/");
    const ext = path.extname(f).toLowerCase() || "(none)";
    exts.set(ext, (exts.get(ext) || 0) + 1);
    if (rel.startsWith("sources/raw/")) continue;
    const text = readText(f);
    const words = countWords(text);
    const src = (text.match(/^(?:NOTE )?Source: (.+)$/m) || [])[1]?.trim();
    if (src) firstSource.set(safeUrl(src), rel);
    const e = byFile.get(rel) || {};
    const status = (words < SHELL_WORDS ? "SHELL (almost empty)" : "content") + (e.note ? `; ${e.note}` : "");
    rows.push({ file: rel, origin: e.origin || src || "added by hand", method: e.method || "added by hand", words, status });
  }
  const capturedOrigins = new Set(rows.map((r) => r.origin));
  const pending = log.filter((e) => !e.file && !capturedOrigins.has(e.origin) && !firstSource.has(e.origin));
  const missing = log.filter((e) => e.file && !fs.existsSync(path.join(corpus, e.file)));
  const total = rows.reduce((n, r) => n + r.words, 0);
  const shells = rows.filter((r) => r.status.startsWith("SHELL")).length;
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
    `- Seen but not read yet, or left out: ${pending.length}`,
    ...(missing.length ? [`- Captured before but now MISSING from sources/: ${missing.length}`] : []),
    `- Every kind of file in sources/, counted: ${[...exts].sort().map(([e, n]) => `${e} ${n}`).join(", ") || "none"}`,
    "",
    "| File | From | How it was read | Words | Status |",
    "|---|---|---|---|---|",
    ...rows.map((r) => `| ${cell(r.file)} | ${cell(r.origin)} | ${cell(r.method)} | ${r.words} | ${cell(r.status)} |`),
    ...pending.map((e) => `| (not copied) | ${cell(e.origin)} | ${cell(e.method)} | 0 | ${e.method === "left out" ? "LEFT OUT" : "NOT READ"}: ${cell(e.note)} |`),
    ...missing.map((e) => `| ${cell(e.file)} | ${cell(e.origin)} | ${cell(e.method)} | 0 | MISSING: the file is gone |`),
    "",
  ];
  safeDir(corpus);
  safeWrite(path.join(corpus, "manifest.md"), lines.join("\n"));
  return { files: rows.length, words: total, shells, pending: pending.length, missing: missing.length };
}

// ---------- the command ----------

export async function main(argv) {
  const args = [...argv];
  const ni = args.indexOf("--name");
  const name = ni >= 0 ? slugify(args.splice(ni, 2)[1]) : null;
  const [src, corpusArg] = args;
  if (!src || !corpusArg) {
    console.log("Usage: node grab.mjs <link, file or folder> <study folder> [--name <short-name>]\n       node grab.mjs measure <study folder>");
    return 2;
  }
  const corpus = path.resolve(corpusArg);
  if (src === "measure") {
    const m = measure(corpus);
    console.log(`Measured: ${m.files} files, ${m.words.toLocaleString("en-US")} words, ${m.shells} almost empty, ${m.pending} not read or left out${m.missing ? `, ${m.missing} MISSING` : ""}. Wrote manifest.md.`);
    return 0;
  }
  const isUrl = /^https?:\/\//i.test(src) || YT.test(src);
  const url = isUrl ? (/^https?:/i.test(src) ? src : `https://${src}`) : null;
  const origin = url ? safeUrl(url) : path.resolve(src);
  let code = 0;
  try {
    safeDir(corpus, "sources");
    if (url) {
      const r = YT.test(url) ? await grabYouTube(url, corpus, name) : await grabPage(url, corpus, name);
      console.log(`Saved ${path.relative(corpus, r.file)}: ${r.words} words.`);
      if (r.links?.length) console.log(`The page links to ${r.links.length} more pages on the same site (list in sources/raw/). Ask before grabbing a whole site.`);
    } else if (fs.existsSync(src) && fs.statSync(src).isDirectory()) {
      const r = await grabFolder(path.resolve(src), corpus);
      console.log(`Folder: ${r.total} files seen, ${r.done.length} read, ${r.notRead.length} not read or left out.`);
      for (const n of r.notRead) console.log(`  not read: ${n}`);
    } else if (fs.existsSync(src)) {
      const r = await grabFile(path.resolve(src), corpus, name || slugify(path.basename(src).replace(/\.[^.]+$/, ""), "file"));
      console.log(`Saved ${path.relative(corpus, r.file)}: ${r.words} words.`);
    } else {
      console.log(`Not a link, a file or a folder: ${src}`);
      return 2;
    }
  } catch (e) {
    const plainWay = e instanceof NeedsPlainWay;
    try {
      if (!readLog(corpus).some((x) => x.origin === origin)) addLog(corpus, { origin, method: "not read yet", note: plainWay ? "see the message from the capture" : `failed: ${e.message}` });
    } catch {
      // the study folder itself is the problem; the message below says why
    }
    console.log(plainWay ? `NEEDS THE PLAIN WAY: ${e.message}` : `FAILED: ${e.message}`);
    code = plainWay ? 3 : 1;
  }
  try {
    measure(corpus);
  } catch (e) {
    console.log(`FAILED to write the manifest: ${e.message}`);
    return 1;
  }
  return code;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  process.exitCode = await main(process.argv.slice(2));
}
