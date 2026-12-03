#!/usr/bin/env node
// Compares two brand-check reports (brand-check.mjs --json): the pull request's pages against the branch it merges into.
//
//   node compare.mjs <head.json> [<base.json>]
//
// Fails (exit 1) only for FAILs the pull request adds, so pages that already had findings before CI existed don't
// block every change. Without a base report (a run by hand) it only reports. Writes a summary for the run page and
// an annotation on each new FAIL.
import { readFileSync, appendFileSync } from 'node:fs';

const [headPath, basePath] = process.argv.slice(2);
const load = (p) => JSON.parse(readFileSync(p, 'utf8'));
const head = load(headPath);
const base = basePath ? load(basePath) : null;

// The site folder is checked out as "site" for both runs, so file paths read site/index.html. Drop that prefix.
const file = (f) => f.file.replace(/^site[\\/]/, '');
// Measurements (word counts, scroll positions, widths) move with any edit, so they aren't part of a finding's identity.
const key = (f) => `${file(f)}\u0000${f.gate}\u0000${f.evidence.replace(/\d+(\.\d+)?/g, '#')}`;

const fails = (r) => r.findings.filter((f) => f.grade === 'FAIL');
const count = (r) => { const m = new Map(); for (const f of fails(r)) m.set(key(f), (m.get(key(f)) || 0) + 1); return m; };

let added = [];
if (base) {
  const before = count(base);
  for (const f of fails(head)) {
    const k = key(f);
    const left = before.get(k) || 0;
    if (left > 0) before.set(k, left - 1);
    else added.push(f);
  }
}

const grades = (r) => ['FAIL', 'REFLEX', 'WARN'].map((g) => r.findings.filter((f) => f.grade === g).length);
const [hf, hr, hw] = grades(head);
const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const out = [];
out.push('## Brand check');
out.push('');
if (base) {
  const [bf, br, bw] = grades(base);
  out.push(added.length
    ? `**${added.length} new FAIL${added.length === 1 ? '' : 's'}** in this pull request. Fix ${added.length === 1 ? 'it' : 'them'} before merging (voice.md, "Before any page ships").`
    : '**No new FAILs.** This pull request adds no brand-check failures.');
  out.push('');
  out.push('| | Fail | Reflex | Warn |');
  out.push('|---|---|---|---|');
  out.push(`| Before (base branch) | ${bf} | ${br} | ${bw} |`);
  out.push(`| After (this pull request) | ${hf} | ${hr} | ${hw} |`);
} else {
  out.push(`${hf} fail, ${hr} reflex, ${hw} warn. Run by hand: report only.`);
}
out.push('');
if (added.length) {
  out.push('### New FAILs');
  out.push('');
  out.push('| Page | Gate | Finding | Fix |');
  out.push('|---|---|---|---|');
  for (const f of added) out.push(`| ${esc(file(f))}:${f.line} | ${esc(f.gate)} | ${esc(f.evidence)} | ${esc(f.fix)} |`);
  out.push('');
}
const order = { FAIL: 0, REFLEX: 1, WARN: 2 };
const all = [...head.findings].sort((a, b) => (order[a.grade] ?? 3) - (order[b.grade] ?? 3) || file(a).localeCompare(file(b)) || a.line - b.line);
if (all.length) {
  out.push(`<details><summary>Every finding on this pull request's pages (${all.length})</summary>`);
  out.push('');
  out.push('| Grade | Page | Gate | Finding | Fix |');
  out.push('|---|---|---|---|---|');
  for (const f of all) out.push(`| ${f.grade} | ${esc(file(f))}:${f.line} | ${esc(f.gate)} | ${esc(f.evidence)} | ${esc(f.fix)} |`);
  out.push('');
  out.push('</details>');
}
out.push('');
out.push(`Render: ${head.summary?.render ?? 'unknown'}. Hallmark house rules are filtered out as in tools/brand-check.mjs.`);

const text = out.join('\n') + '\n';
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
console.log(text);
for (const f of added) {
  const msg = `[${f.gate}] ${f.evidence}. Fix: ${f.fix}`.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`::error file=${file(f)},line=${Math.max(1, f.line || 1)},title=Brand check::${msg}`);
}
process.exit(added.length ? 1 : 0);
