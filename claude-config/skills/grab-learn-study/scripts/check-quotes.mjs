#!/usr/bin/env node
// Check every quote on the answer cards against the source file it names,
// before the cards count as filed. Part of the grab-learn-study skill.
//
//   node check-quotes.mjs <study folder> [card or study file ...]
//   (no files named: every .md in <study folder>/cards and /study, and START-HERE.md)
//
// A quote is words in double quotes followed by their source in backticks,
// the way cards cite:
//     "the line as the source says it" (`sources/lesson-3.txt`)
//     "the line" `sources/talk.vtt @ 04:12`
// It passes when the quoted words are in that source, as whole words,
// ignoring spacing, curly quotes, dashes, capitals and bold or italic marks.
// "..." inside a quote means words were cut: each piece must be there, in
// order. Caption timing lines and pasted transcript times are ignored, so a
// quote may run across two captions. It checks the words, not the line
// number or the time after the file name.
//
// The source must be a file in <study folder>/sources/. A card cannot cite
// itself, another card, or a file anywhere else on the computer.
// Every card in cards/ must carry at least one quote that passes.
//
// Exit 0 when every quote is found and every card has one, 1 otherwise,
// 2 on wrong usage. The last line says "N of N quotes found".
//
// Why it exists: quotes copied by eye drift a word at a time, and a read by
// eye misses it. This does not.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const Q = `"\u201c\u201d`;
const PAIR = new RegExp(
  `[${Q}]([^${Q}\\n]{3,600})[${Q}]\\s*(?:\\([^)\`]*\\)\\s*)?(?:\\(\\s*|[-:,]\\s*|in\\s+)?` +
    "`([^`]+?\\.(?:md|srt|vtt|txt|html))(?::\\d+(?:-\\d+)?)?(?:\\s[^`]*)?`",
  "g"
);
const TIMING = /^(?:\d+\n)?[\d:.,]+ --> [\d:.,]+.*\n/gm;
const PASTED_TIME = /^\s*\d{1,2}(?::\d{2}){1,2}\s*$/gm;
const CUT = /\s*(?:\.\.\.|…|\[\.\.\.\])\s*/;
const WORDCH = /[\p{L}\p{N}]/u;

export function norm(s) {
  return s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(^|[^\p{L}\p{N}*])\*(?=\S)([^*\n]*?\S)\*(?![\p{L}\p{N}])/gu, "$1$2")
    .replace(/(^|[^\p{L}\p{N}_])_(?=\S)([^_\n]*?\S)_(?![\p{L}\p{N}])/gu, "$1$2")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Each piece of the quote, in order, as whole words: "10" never matches inside "100". */
export function found(quote, text) {
  const pieces = norm(quote).split(CUT).filter(Boolean);
  if (!pieces.length) return false;
  let at = 0;
  for (const piece of pieces) {
    let i = text.indexOf(piece, at);
    const whole = (k) =>
      (!WORDCH.test(piece[0]) || k === 0 || !WORDCH.test(text[k - 1])) &&
      (!WORDCH.test(piece[piece.length - 1]) || k + piece.length >= text.length || !WORDCH.test(text[k + piece.length]));
    while (i >= 0 && !whole(i)) i = text.indexOf(piece, i + 1);
    if (i < 0) return false;
    at = i + piece.length;
  }
  return true;
}

function walkMd(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkMd(p));
    else if (e.name.endsWith(".md")) out.push(p);
  }
  return out.sort();
}

const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel);
};

export function check(files, base, { requireQuote = [] } = {}) {
  const cache = new Map();
  let sourcesReal = null;
  try {
    sourcesReal = fs.realpathSync(path.join(base, "sources"));
  } catch {
    // no sources folder: every quote is NO SOURCE
  }
  /** The text of a file in sources/, or a reason it cannot be used. */
  const source = (rel) => {
    if (!sourcesReal) return { why: "there is no sources/ folder" };
    if (path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) return { why: "a source must be a file in sources/, not a full path" };
    const clean = rel.replace(/\\/g, "/").replace(/^\.\//, "");
    const cand = clean.startsWith("sources/") ? path.join(base, clean) : path.join(base, "sources", clean);
    let real;
    try {
      real = fs.realpathSync(cand);
    } catch {
      return { why: "no such file" };
    }
    if (!inside(real, sourcesReal)) return { why: "not a file in sources/" };
    if (!fs.statSync(real).isFile()) return { why: "not a file" };
    if (!cache.has(real)) {
      let raw = fs.readFileSync(real, "utf8").replace(/\r\n?/g, "\n");
      if (/\.(srt|vtt)$/i.test(real)) raw = raw.replace(TIMING, "");
      raw = raw.replace(PASTED_TIME, "");
      cache.set(real, norm(raw));
    }
    return { text: cache.get(real) };
  };
  let total = 0;
  let passed = 0;
  const problems = [];
  for (const fn of files) {
    let good = 0;
    for (const m of fs.readFileSync(fn, "utf8").matchAll(PAIR)) {
      const [, quote, rel] = m;
      total++;
      const s = source(rel.trim());
      if (s.why) problems.push(["NO SOURCE", fn, quote, `${rel} (${s.why})`]);
      else if (found(quote, s.text)) {
        passed++;
        good++;
      } else problems.push(["NOT IN SOURCE", fn, quote, rel]);
    }
    if (!good && requireQuote.includes(fn)) problems.push(["NO QUOTE", fn, "this card quotes nothing that checks out", "every card needs one"]);
  }
  return { total, passed, problems };
}

export function main(argv) {
  const [baseArg, ...named] = argv;
  if (!baseArg || !fs.existsSync(baseArg) || !fs.statSync(baseArg).isDirectory()) {
    console.log("Usage: node check-quotes.mjs <study folder> [card or study file ...]");
    return 2;
  }
  const base = path.resolve(baseArg);
  const start = path.join(base, "START-HERE.md");
  const cards = walkMd(path.join(base, "cards"));
  const files = named.length
    ? named.map((f) => path.resolve(f))
    : [...cards, ...walkMd(path.join(base, "study")), ...(fs.existsSync(start) ? [start] : [])];
  const requireQuote = named.length ? files.filter((f) => cards.includes(f)) : cards;
  const { total, passed, problems } = check(files, base, { requireQuote });
  for (const [kind, fn, quote, rel] of problems) {
    console.log(`${kind}: ${path.relative(base, fn)}: "${quote.slice(0, 110)}" \`${rel}\``);
  }
  console.log(`${passed} of ${total} quotes found in their source; ${problems.length} to fix`);
  if (!total) {
    console.log('No quotes found. Every card quotes its source: "the words" then (`sources/file.txt`).');
    return 1;
  }
  return problems.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  process.exitCode = main(process.argv.slice(2));
}
