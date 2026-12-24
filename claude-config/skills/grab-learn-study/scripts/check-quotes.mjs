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
//     "the line" `sources/talk.vtt:42`
// It passes when the quoted words are in that source, ignoring spacing, curly
// quotes, dashes, capitals and bold or italic marks. "..." inside a quote
// means words were cut: each piece must be there, in order. Caption timing
// lines are ignored, so a quote may run across two captions.
//
// Exit 0 when every quote is found, 1 when any is missing or its source file
// is not there, 2 on wrong usage. The last line says "N of N quotes found".
//
// Why it exists: quotes copied by eye drift a word at a time, and a read by
// eye misses it. This does not.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PAIR =
  /"([^"\n]{12,600})"\s*(?:\([^)`]*\)\s*)?(?:\(\s*|[-:,]\s*|in\s+)?`([^`]+?\.(?:md|srt|vtt|txt|html))(?::\d+(?:-\d+)?)?(?:\s[^`]*)?`/g;
const TIMING = /^(?:\d+\n)?[\d:.,]+ --> [\d:.,]+.*\n/gm;
const CUT = /\s*(?:\.\.\.|…|\[\.\.\.\])\s*/;

export function norm(s) {
  return s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function found(quote, text) {
  let at = 0;
  for (const piece of norm(quote).split(CUT).filter(Boolean)) {
    const i = text.indexOf(piece, at);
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

export function check(files, base) {
  const cache = new Map();
  const source = (rel, card) => {
    const roots = [base, path.dirname(card)];
    const cands = path.isAbsolute(rel) ? [rel] : roots.map((r) => path.join(r, rel.replace(/^\.\//, "")));
    for (const f of cands) {
      if (fs.existsSync(f) && fs.statSync(f).isFile()) {
        if (!cache.has(f)) {
          let raw = fs.readFileSync(f, "utf8").replace(/\r\n?/g, "\n");
          if (/\.(srt|vtt)$/i.test(f)) raw = raw.replace(TIMING, "");
          cache.set(f, norm(raw));
        }
        return cache.get(f);
      }
    }
    return null;
  };
  let total = 0;
  let passed = 0;
  const problems = [];
  for (const fn of files) {
    for (const m of fs.readFileSync(fn, "utf8").matchAll(PAIR)) {
      const [, quote, rel] = m;
      total++;
      const text = source(rel.trim(), fn);
      if (text === null) problems.push(["NO SOURCE", fn, quote, rel]);
      else if (found(quote, text)) passed++;
      else problems.push(["NOT IN SOURCE", fn, quote, rel]);
    }
  }
  return { total, passed, problems };
}

export function main(argv) {
  const [baseArg, ...named] = argv;
  if (!baseArg || !fs.existsSync(baseArg)) {
    console.log("Usage: node check-quotes.mjs <study folder> [card or study file ...]");
    return 2;
  }
  const base = path.resolve(baseArg);
  const start = path.join(base, "START-HERE.md");
  const files = named.length
    ? named.map((f) => path.resolve(f))
    : [...walkMd(path.join(base, "cards")), ...walkMd(path.join(base, "study")), ...(fs.existsSync(start) ? [start] : [])];
  const { total, passed, problems } = check(files, base);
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
