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
// not; a refresh that fails is shown beside the good capture it kept; a
// captured file that later goes missing is listed as missing.
//
// It never copies a file that looks like keys or passwords (.env, .pem,
// credentials.json, anything in .ssh or .aws and the like, or text holding a
// private key); it lists it as left out, with no content. Tokens and keys are
// taken out of every link it saves. It never overwrites a source someone
// corrected by hand, and never writes through a link that leads out of the
// study folder.
//
// Exit 0 done, 1 failed, 2 wrong usage, 3 needs the plain way (message says which).
//
// Sources are saved as .txt (or .vtt for captions) on purpose: the vault's
// search reads .md files, so questions land on the answer cards, not raw pages.

import crypto from "node:crypto";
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

/** Cannot be done here; the message says the plain way. `note` goes in the manifest. */
export class NeedsPlainWay extends Error {
  constructor(message, { note, method = "not read yet", base } = {}) {
    super(message);
    this.note = note;
    this.method = method;
    this.base = base;
  }
}

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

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
  let lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  if (/^WEBVTT/.test(lines[0] || "")) i = 1;
  while (i < lines.length && !lines[i].trim() && i < 3) i++;
  const top = i;
  while (i < lines.length && /^(NOTE )?(Source|Title|Captured|Read by|Kept): /.test(lines[i])) i++;
  if (i > top) while (i < lines.length && !lines[i].trim()) i++;
  lines = lines.slice(i);
  const body = lines
    .join("\n")
    .replace(/^(?:\d+\s*\n)?[\d:.,]+ --> [\d:.,]+.*$/gm, "")
    .replace(/^\s*\d{1,2}(?::\d{2}){1,2}\s*$/gm, "")
    .replace(/^=== page \d+ ===$/gm, "");
  return (body.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || []).length;
}

/** A link fit to show and keep: no user name or password, no fragment, tokens and keys removed. */
export function safeUrl(u) {
  try {
    const url = new URL(u);
    url.username = "";
    url.password = "";
    url.hash = "";
    for (const k of [...url.searchParams.keys()])
      if (/token|key|sig|signature|auth|session|passw|pwd|^pw$|^pin$|otp|secret|code|access|expires|policy|credential|jwt/i.test(k)) url.searchParams.set(k, "REMOVED");
    return url.href;
  } catch {
    return String(u);
  }
}

// ---------- what must never be copied ----------

const KEY_NAMES = [
  /^\.env(\..*)?$/i, /\.env$/i, /\.pem$/i, /\.key$/i, /\.p12$/i, /\.pfx$/i, /\.kdbx$/i, /\.keychain(-db)?$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, /adminsdk.*\.json$/i, /^service-account.*\.json$/i, /^client_secret.*\.json$/i,
  /^credentials(\..*)?$/i, /^token_cache\.json$/i, /^secrets?\.(ya?ml|json|txt)$/i, /^\.npmrc$/i, /^\.pypirc$/i, /^\.netrc$/i,
  /^hosts\.ya?ml$/i, /password/i, /passwd/i,
];
const KEY_DIRS = new Set([".ssh", ".aws", ".gnupg", ".secrets", ".kube", ".docker", "keychains", "1password", "bitwarden"]);
const KEY_CONFIG = new Set(["gh", "gws", "gcloud", "op", "hub"]);
const inKeyFolder = (file) => {
  const segs = path.resolve(file).split(/[\\/]/).slice(0, -1).map((x) => x.toLowerCase());
  return segs.some((x, i) => KEY_DIRS.has(x) || (x === ".config" && (KEY_CONFIG.has(segs[i + 1]) || /^gws-/.test(segs[i + 1] || ""))));
};
const KEY_TEXT = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bxox[abprs]-[A-Za-z0-9-]{10,}\b|\bsk-[A-Za-z0-9_-]{20,}\b|\bAIza[0-9A-Za-z_-]{35}\b/;
export const looksLikeKeyFile = (file) => KEY_NAMES.some((r) => r.test(path.basename(file))) || inKeyFolder(file);
export const holdsAKey = (text) => KEY_TEXT.test(text);
// Public web pages often carry a site's own public browser key (a map, a payment form); only a private key block counts there.
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
export const holdsAPrivateKey = (text) => PRIVATE_KEY.test(text);
const KEY_NOTE = "it holds something that looks like a private key or an access key, so it was not copied";

// ---------- reading text files in whatever encoding they were saved in ----------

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
    return decode1252(buf);
  }
}

// Old Windows text (windows-1252). Done by hand: some Node versions read it as Latin-1, which loses the euro sign and curly quotes.
const CP1252 = "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";
function decode1252(buf) {
  const out = new Uint16Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = buf[i] >= 0x80 && buf[i] <= 0x9f ? CP1252.charCodeAt(buf[i] - 0x80) : buf[i];
  return new TextDecoder("utf-16le").decode(out);
}
const readText = (file) => decodeText(fs.readFileSync(file));
const looksBinary = (text) => /[\u0000-\u0008\u000e-\u001a]/.test(text) || (text.match(/\uFFFD/g) || []).length > Math.max(10, text.length / 50);
const badChars = (text) => (/\uFFFD/.test(text) ? "some characters could not be read" : undefined);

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
      if (u.host === host && /^https?:$/.test(u.protocol) && u.href !== base) out.add(safeUrl(u.href));
    } catch {
      // not a link
    }
  }
  return [...out];
}

// ---------- writing only inside the study folder ----------

function noLink(corpus, at) {
  if (fs.existsSync(at) && fs.lstatSync(at).isSymbolicLink())
    throw new Error(`${path.relative(corpus, at) || at} is a link to somewhere else; refusing to read or write through it. Give the study a real folder`);
}
/** A folder inside the study folder, made if missing; refuses any part of it that is a link. */
function safeDir(corpus, ...parts) {
  fs.mkdirSync(corpus, { recursive: true });
  noLink(corpus, corpus);
  let at = corpus;
  for (const p of parts) {
    at = path.join(at, p);
    noLink(corpus, at);
    fs.mkdirSync(at, { recursive: true });
  }
  return at;
}
/** Replace a file in one step, keeping its permissions; never through a link. */
function safeWrite(file, data) {
  let mode = null;
  if (fs.existsSync(file)) {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) throw new Error(`${file} is a link to somewhere else; refusing to write through it`);
    mode = st.mode & 0o777;
  }
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmp, data, { flag: "wx", mode: mode ?? 0o666 });
  if (mode !== null) fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

// ---------- the log: one record per source ----------
// A record: { id, origin, file?, words?, hash?, method, note?, lastFailure?, captured }
// id is a hash of the source exactly as given, so two links that differ only in a token stay two sources;
// origin is the same source fit to show, with tokens removed.

const rawDir = (corpus) => path.join(corpus, "sources", "raw");
const logPath = (corpus) => path.join(rawDir(corpus), "grab-log.json");
function readLog(corpus) {
  noLink(corpus, corpus);
  noLink(corpus, path.join(corpus, "sources"));
  noLink(corpus, rawDir(corpus));
  const p = logPath(corpus);
  if (!fs.existsSync(p)) return [];
  noLink(corpus, p);
  try {
    const log = JSON.parse(fs.readFileSync(p, "utf8"));
    if (Array.isArray(log)) return log.filter((e) => e && typeof e === "object" && typeof e.origin === "string");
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
function recordSuccess(corpus, rec) {
  const log = readLog(corpus).filter((e) => e.id !== rec.id && e.file !== rec.file);
  log.push({ ...rec, captured: today() });
  writeLog(corpus, log);
}
/** A failure never wipes a good capture of the same source: it is noted beside it. */
function recordFailure(corpus, { id, origin, method = "not read yet", note, base }) {
  const log = readLog(corpus);
  const prev = log.find((e) => e.id === id);
  if (prev && prev.file) prev.lastFailure = `${today()}: ${note || "the refresh failed"}`;
  else {
    const i = log.indexOf(prev);
    const rec = { id, origin, method, note, ...(base ? { base } : {}), captured: today() };
    if (i >= 0) log[i] = rec;
    else log.push(rec);
  }
  writeLog(corpus, log);
}

export const sourceId = (src) => sha(/^https?:/i.test(src) ? String(src) : path.resolve(src));

function freeName(corpus, base, exts) {
  const dir = path.join(corpus, "sources");
  const taken = new Set(readLog(corpus).flatMap((e) => (e.file ? [path.basename(e.file).replace(/\.[^.]+$/, "")] : e.base ? [e.base] : [])));
  for (let i = 1; ; i++) {
    const b = i === 1 ? base : `${base}-${i}`;
    if (taken.has(b)) continue;
    if (!exts.some((e) => fs.existsSync(path.join(dir, `${b}${e}`)) || fs.existsSync(path.join(dir, "raw", `${b}${e}`)))) return b;
  }
}
/** The base name for a source: the same one again when this exact source was captured before. */
function nameFor(corpus, id, wanted) {
  const prev = readLog(corpus).find((e) => e.id === id && (e.file || e.base));
  if (prev) return prev.file ? path.basename(prev.file).replace(/\.[^.]+$/, "") : prev.base;
  return freeName(corpus, wanted, [".txt", ".vtt", ".srt", ".html", ".pdf", ".links.txt"]);
}

function save(corpus, base, ext, text, rec) {
  const dir = safeDir(corpus, "sources");
  const rel = `sources/${base}${ext}`;
  const file = path.join(dir, `${base}${ext}`);
  const body = text.endsWith("\n") ? text : text + "\n";
  if (fs.existsSync(file)) {
    const prev = readLog(corpus).find((e) => e.file === rel);
    const now = sha(fs.readFileSync(file));
    if (!prev || (prev.hash && prev.hash !== now))
      throw new NeedsPlainWay(
        `${rel} was changed or added by hand, so it was kept as it is and this capture was not saved. ` +
          "To replace it, move that file out of sources/ first, then capture again.",
        { note: `a fresh capture was not saved over ${rel}, which was edited by hand` }
      );
  }
  safeWrite(file, body);
  const words = countWords(body);
  recordSuccess(corpus, { ...rec, file: rel, words, hash: sha(Buffer.from(body)) });
  return { file, words };
}

function header(fields) {
  return Object.entries(fields).map(([k, v]) => `${k}: ${String(v).replace(/\s+/g, " ")}`).join("\n") + "\n\n";
}

// ---------- optional tools, found only in real install folders ----------

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
/** The full path of a program, from the PATH's absolute folders only; never the current folder. */
export function findTool(name) {
  const exts = WIN ? [".exe", ".com"] : [""];
  const cwd = real(".");
  for (const dir of (process.env.PATH || process.env.Path || "").split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir) || real(dir) === cwd) continue;
    for (const e of exts) {
      const f = path.join(dir, name + e);
      try {
        const st = fs.statSync(f);
        if (st.isFile() && (WIN || st.mode & 0o111)) return f;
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
    throw new NeedsPlainWay("could not reach the link. Plain way: check the link, or ask the person to copy the page text and paste it here.", {
      note: `could not reach it (${e.cause?.code || "no answer"})`,
    });
  }
  if (!r.ok) {
    throw new NeedsPlainWay(
      `the link answered ${r.status}. Some sites refuse programs. Plain way: use your own web page reading tool on it, ` +
        "or ask the person to open the page, select all of its text, copy it and paste it here; save that in sources/ as a .txt file " +
        "with the line Source: and the link at the top.",
      { note: `the link answered ${r.status}` }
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

/** A PDF from a file, a link, or bytes already downloaded. Nothing reaches the study folder until it is read and checked. */
async function grabPdf(src, corpus, wanted, bytes) {
  const id = sourceId(src);
  const web = /^https?:/i.test(src);
  const origin = web ? safeUrl(src) : src;
  const name = nameFor(corpus, id, wanted);
  let file = src;
  let tmp = null;
  try {
    if (web) {
      const data = bytes || Buffer.from(await (await fetchIt(src)).arrayBuffer());
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "grab-pdf-"));
      file = path.join(tmp, "download.pdf");
      fs.writeFileSync(file, data);
    }
    const got = pdfPages(file);
    const text = got ? got.pages.map((p, i) => `=== page ${i + 1} ===\n${p.trim()}`).join("\n\n") : "";
    if (got && (web ? holdsAPrivateKey(text) : holdsAKey(text))) throw new NeedsPlainWay(`the PDF was left out: ${KEY_NOTE}.`, { note: KEY_NOTE, method: "left out" });
    const keepRaw = () => web && safeWrite(path.join(safeDir(corpus, "sources", "raw"), `${name}.pdf`), fs.readFileSync(file));
    if (!got || countWords(text) < SHELL_WORDS) {
      const prev = readLog(corpus).find((e) => e.id === id && e.file);
      const there = prev?.file || (fs.existsSync(path.join(corpus, "sources", `${name}.txt`)) && `sources/${name}.txt`);
      if (!prev) keepRaw();
      throw new NeedsPlainWay(
        `${got ? "This PDF has almost no text in it; it may be scanned pages." : "No PDF reader on this computer."} ` +
          (there
            ? `${there} is already there and was kept as it is; run measure. `
            : `Plain way: read ${web ? `sources/raw/${name}.pdf` : "the PDF"} yourself with your file reading tool, a few pages at a time, and write what each page says, ` +
              `word for word, to sources/${name}.txt. Its first line is "Source: ${origin}", its second "Read by: Claude, from the PDF", ` +
              'then a blank line, then each page with a line "=== page N ===" before it. Then run measure. ') +
          "Better tool, free and optional: pdftotext.",
        { note: got ? "the PDF has almost no text, it may be scanned pictures" : "no PDF reader on this computer", base: name }
      );
    }
    const blank = got.pages.map((p, i) => (countWords(p) < 5 ? i + 1 : 0)).filter(Boolean);
    const note = blank.length ? `pages with no text (pictures? look at them): ${blank.join(", ")}` : undefined;
    const out = save(corpus, name, ".txt", header({ Source: origin, Captured: today(), "Read by": got.how }) + text, { id, origin, method: got.how, note });
    keepRaw();
    return out;
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function grabPage(url, corpus, wanted) {
  const r = await fetchIt(url);
  const id = sourceId(url);
  const origin = safeUrl(url);
  const finalUrl = safeUrl(r.url || url);
  const type = (r.headers.get("content-type") || "").toLowerCase();
  const pathname = new URL(r.url || url).pathname;
  const prev = readLog(corpus).find((e) => e.id === id && e.file);
  if (!/html|xml/.test(type)) {
    // Not a page: look at what really came, not only at what the server called it.
    const data = Buffer.from(await r.arrayBuffer());
    if (data.subarray(0, 5).toString("latin1") === "%PDF-") return grabPdf(url, corpus, wanted || slugify(path.basename(pathname).replace(/\.[^.]+$/, ""), "document"), data);
    const text = decodeText(data);
    const texty = /^text\//.test(type) || ((!type || /octet-stream/.test(type)) && /\.(txt|md|markdown)$/i.test(pathname));
    if (!texty || looksBinary(text)) {
      const kind = type.split(";")[0] || "file of no stated kind";
      throw new NeedsPlainWay(`the link is a ${kind}, not a page or text this can read. Plain way: download it and add it as a file.`, { note: `a ${kind}, not a page` });
    }
    if (holdsAPrivateKey(text)) throw new NeedsPlainWay(`the link was left out: ${KEY_NOTE}.`, { note: KEY_NOTE, method: "left out" });
    const name = nameFor(corpus, id, wanted || slugify(path.basename(pathname).replace(/\.[^.]+$/, ""), slugify(new URL(url).host)));
    return save(corpus, name, ".txt", header({ Source: finalUrl, Captured: today() }) + text, { id, origin, method: "plain text from the web, as it is", note: badChars(text) });
  }
  const html = await r.text();
  if (holdsAPrivateKey(html)) throw new NeedsPlainWay(`the page was left out: ${KEY_NOTE}.`, { note: KEY_NOTE, method: "left out" });
  const { title, text, kept } = htmlToText(html);
  const name = nameFor(corpus, id, wanted || slugify(title || pathname, slugify(new URL(url).host)));
  const links = sameSiteLinks(html, r.url || url);
  const keepRaw = () => {
    const raw = safeDir(corpus, "sources", "raw");
    safeWrite(path.join(raw, `${name}.html`), html);
    safeWrite(path.join(raw, `${name}.links.txt`), links.length ? links.join("\n") + "\n" : "");
  };
  if (countWords(text) < SHELL_WORDS) {
    const there = prev?.file || (fs.existsSync(path.join(corpus, "sources", `${name}.txt`)) && `sources/${name}.txt`);
    if (!prev) keepRaw();
    throw new NeedsPlainWay(
      "the page has almost no text until a browser runs it. " +
        (there
          ? `${there} is already there and was kept as it is. If the page really changed, save its new text as sources/${name}-new.txt with the line "Source: ${origin}" at the top.`
          : `Plain way: use your own web page reading tool on it, or ask the person to open it, select all, copy and paste it here; save that as sources/${name}.txt with the line "Source: ${origin}" at the top.`),
      { note: "the page has almost no text without a browser", base: name }
    );
  }
  const out = save(corpus, name, ".txt", header({ Source: finalUrl, Title: title, Captured: today(), Kept: kept }) + text, {
    id,
    origin,
    method: "web page, read by grab.mjs",
  });
  keepRaw();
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
  const id = sourceId(url);
  const origin = safeUrl(url);
  const pasteName = `${wanted || "video"}-transcript`;
  const plain = fs.existsSync(path.join(corpus, "sources", `${pasteName}.txt`))
    ? `sources/${pasteName}.txt is already there and was kept as it is; run measure.`
    : "Plain way: ask the person to open the video on YouTube, click ...more under the title, then Show transcript, select " +
      `the transcript text, copy it and paste it here. Save it, timestamps and all, as sources/${pasteName}.txt with ` +
      `"Source: ${origin}" as the first line, then run measure.`;
  const tool = findTool("yt-dlp");
  if (!tool)
    throw new NeedsPlainWay(`YouTube does not hand captions to plain programs any more. ${plain} Better tool, free and optional: yt-dlp. With their yes you can install it, then run this again.`, {
      note: "needs the transcript pasted, or yt-dlp",
    });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "grab-yt-"));
  try {
    const title = runTool(tool, ["--skip-download", "--print", "%(title)s", url]).out.trim();
    const r = runTool(tool, ["--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", "en,en-US,en-GB,en-orig", "--sub-format", "vtt", "-o", path.join(tmp, "v.%(ext)s"), url]);
    const files = fs.readdirSync(tmp).filter((f) => f.endsWith(".vtt"));
    if (!files.length)
      throw new NeedsPlainWay(`No English captions came back. ${plain} Better tool, free and optional: whisper, which makes a transcript from the sound.`, {
        note: `no English captions came back${r.ok ? "" : " (yt-dlp reported an error)"}`,
      });
    const pick = files.find((f) => /\.en\.vtt$/.test(f)) || files[0];
    const name = nameFor(corpus, id, wanted || slugify(title, "video"));
    const vtt = cleanVtt(fs.readFileSync(path.join(tmp, pick), "utf8"));
    const body = `WEBVTT\n\nNOTE Source: ${origin}\nNOTE Title: ${title.replace(/\s+/g, " ")}\nNOTE Captured: ${today()} by yt-dlp\n\n` + vtt.replace(/^WEBVTT\n\n/, "");
    const note = r.ok ? undefined : "yt-dlp reported an error; check the captions run to the end of the video";
    return save(corpus, name, ".vtt", body, { id, origin, method: "YouTube captions, by yt-dlp", note });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function grabMedia(file, corpus, wanted) {
  const id = sourceId(file);
  const tool = findTool("whisper");
  const plain = "Plain way: ask for its transcript or captions file and add that instead.";
  if (!tool) throw new NeedsPlainWay(`${path.basename(file)} is sound or video. ${plain} Better tool, free and optional: whisper, which writes a transcript on this computer.`, { note: "sound or video with no transcript" });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "grab-whisper-"));
  try {
    const r = runTool(tool, [file, "--model", "base", "--output_format", "vtt", "--output_dir", tmp]);
    const vtt = fs.readdirSync(tmp).find((f) => f.endsWith(".vtt"));
    if (!r.ok || !vtt) throw new NeedsPlainWay(`whisper could not transcribe ${path.basename(file)}. ${plain}`, { note: "whisper could not transcribe it" });
    const text = fs.readFileSync(path.join(tmp, vtt), "utf8").replace(/^WEBVTT\s*/, "");
    return save(corpus, nameFor(corpus, id, wanted), ".vtt", `WEBVTT\n\nNOTE Source: ${file}\nNOTE Captured: ${today()} by whisper\n\n${text}`, { id, origin: file, method: "transcribed by whisper" });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function walk(dir, skip) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.name.startsWith(".") || e.name === "node_modules") {
      if (e.isFile() && looksLikeKeyFile(e.name)) out.push(p);
      continue;
    }
    if (skip && real(p) === skip) continue;
    if (e.isDirectory()) out.push(...walk(p, skip));
    else if (e.isFile()) out.push(p);
  }
  return out.sort();
}

async function grabFile(file, corpus, wanted) {
  file = real(file);
  const id = sourceId(file);
  const ext = path.extname(file).toLowerCase();
  const origin = file;
  const leftOut = (note) => {
    throw new NeedsPlainWay(`${path.basename(file)} was left out: ${note}.`, { note, method: "left out" });
  };
  if (looksLikeKeyFile(file)) leftOut("its name or folder says it holds keys or passwords, so it was not opened");
  const name = () => nameFor(corpus, id, wanted);
  if (TEXT_EXT.has(ext) || CAPTION_EXT.has(ext) || HTML_EXT.has(ext)) {
    const raw = readText(file);
    if (holdsAKey(raw)) leftOut(KEY_NOTE);
    if (looksBinary(raw)) throw new NeedsPlainWay(`${path.basename(file)} is not really text. Plain way: open it and save it as plain text, then add that.`, { note: "not really text" });
    const note = badChars(raw);
    if (CAPTION_EXT.has(ext)) return save(corpus, name(), ext, raw, { id, origin, method: "captions, copied as is", note });
    if (HTML_EXT.has(ext)) {
      const { title, text, kept } = htmlToText(raw);
      return save(corpus, name(), ".txt", header({ Source: origin, Title: title, Captured: today(), Kept: kept }) + text, { id, origin, method: "web page file, read by grab.mjs", note });
    }
    return save(corpus, name(), ".txt", header({ Source: origin, Captured: today() }) + raw, { id, origin, method: "copied as is", note });
  }
  if (ext === ".pdf") return grabPdf(file, corpus, wanted);
  if (WORD_EXT.has(ext) && process.platform === "darwin") {
    const r = runTool("/usr/bin/textutil", ["-convert", "txt", "-stdout", file]);
    if (r.ok) {
      if (holdsAKey(r.out)) leftOut(KEY_NOTE);
      return save(corpus, name(), ".txt", header({ Source: origin, Captured: today(), "Read by": "textutil, built into macOS" }) + r.out, { id, origin, method: "textutil, built into macOS" });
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
  throw new NeedsPlainWay(`${path.basename(file)} is ${why}.`, { note: why });
}

async function grabFolder(dir, corpus) {
  const files = walk(real(dir), real(corpus));
  const done = [];
  const notRead = [];
  for (const f of files) {
    const rel = path.relative(real(dir), f);
    const wanted = slugify(rel.replace(/\.[^.\\/]+$/, "").split(path.sep).join("--"), "file");
    try {
      await grabFile(f, corpus, wanted);
      done.push(rel);
    } catch (e) {
      if (!(e instanceof NeedsPlainWay)) throw e;
      recordFailure(corpus, { id: sourceId(real(f)), origin: real(f), method: e.method, note: e.note });
      notRead.push(`${rel}: ${e.message}`);
    }
  }
  return { done, notRead, total: files.length };
}

// ---------- measure ----------

const cell = (s) =>
  String(s ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[|`<>[\]]/g, (c) => ({ "|": "\\|", "`": "'", "<": "&lt;", ">": "&gt;", "[": "\\[", "]": "\\]" })[c]);

/** The Source a person wrote at the top of a file saved by hand, if it is really at the top. */
function headerSource(text) {
  const top = text.replace(/\r\n?/g, "\n").split("\n").slice(0, 4);
  const m = (/^WEBVTT/.test(top[0]) ? top.slice(1, 4) : top.slice(0, 1)).join("\n").match(/^(?:NOTE )?Source: (.+)$/m);
  return m ? m[1].trim() : null;
}

export function measure(corpus) {
  const log = readLog(corpus);
  const byFile = new Map(log.filter((e) => e.file).map((e) => [e.file, e]));
  const rows = [];
  const exts = new Map();
  const srcDir = path.join(corpus, "sources");
  const files = fs.existsSync(srcDir) ? walk(srcDir) : [];
  const cleared = new Set();
  for (const f of files) {
    const rel = path.relative(corpus, f).split(path.sep).join("/");
    const ext = path.extname(f).toLowerCase() || "(none)";
    exts.set(ext, (exts.get(ext) || 0) + 1);
    if (rel.startsWith("sources/raw/")) continue;
    const text = readText(f);
    const words = countWords(text);
    const e = byFile.get(rel);
    const src = headerSource(text);
    if (!e && src && words >= SHELL_WORDS) cleared.add(safeUrl(src));
    const notes = [e?.note, e?.lastFailure && `the last refresh failed (${e.lastFailure}), this is the earlier capture`].filter(Boolean);
    const status = (words < SHELL_WORDS ? "SHELL (almost empty)" : "content") + (notes.length ? `; ${notes.join("; ")}` : "");
    rows.push({ file: rel, origin: e?.origin || (src ? safeUrl(src) : "added by hand"), method: e?.method || "added by hand", words, status });
  }
  const pending = log.filter((e) => !e.file && !cleared.has(e.origin));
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
    `- Every kind of file in sources/, counted: ${[...exts].sort().map(([x, n]) => `${x} ${n}`).join(", ") || "none"}`,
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
    try {
      const m = measure(corpus);
      console.log(`Measured: ${m.files} files, ${m.words.toLocaleString("en-US")} words, ${m.shells} almost empty, ${m.pending} not read or left out${m.missing ? `, ${m.missing} MISSING` : ""}. Wrote manifest.md.`);
      return 0;
    } catch (e) {
      console.log(`FAILED: ${e.message}`);
      return 1;
    }
  }
  const isUrl = /^https?:\/\//i.test(src) || YT.test(src);
  const url = isUrl ? (/^https?:/i.test(src) ? src : `https://${src}`) : null;
  let code = 0;
  try {
    safeDir(corpus, "sources");
    if (url) {
      const r = YT.test(url) ? await grabYouTube(url, corpus, name) : await grabPage(url, corpus, name);
      console.log(`Saved ${path.relative(corpus, r.file)}: ${r.words} words.`);
      if (r.links?.length) console.log(`The page links to ${r.links.length} more pages on the same site (list in sources/raw/). Ask before grabbing a whole site.`);
    } else if (fs.existsSync(src) && fs.statSync(src).isDirectory()) {
      const r = await grabFolder(src, corpus);
      console.log(`Folder: ${r.total} files seen, ${r.done.length} read, ${r.notRead.length} not read or left out.`);
      for (const n of r.notRead) console.log(`  not read: ${n}`);
    } else if (fs.existsSync(src)) {
      const r = await grabFile(src, corpus, name || slugify(path.basename(src).replace(/\.[^.]+$/, ""), "file"));
      console.log(`Saved ${path.relative(corpus, r.file)}: ${r.words} words.`);
    } else {
      console.log(`Not a link, a file or a folder: ${src}`);
      return 2;
    }
  } catch (e) {
    const plainWay = e instanceof NeedsPlainWay;
    try {
      const id = url ? sourceId(url) : sourceId(real(src));
      recordFailure(corpus, { id, origin: url ? safeUrl(url) : real(src), method: plainWay ? e.method : "not read yet", note: plainWay ? e.note : `failed: ${e.message}`, base: plainWay ? e.base : undefined });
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
