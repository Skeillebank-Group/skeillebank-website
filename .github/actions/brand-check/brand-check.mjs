#!/usr/bin/env node
// Brand check for Skeillebank pages: Hallmark's sloplint, static and in a real browser (8 widths),
// with the findings that are only Hallmark's own house rules filtered out.
//
//   node tools/brand-check.mjs <site-folder | file.html> [more ...] [--static] [--all] [--json]
//
// Runs on a copy of each site's git-tracked files in the temp folder, so sloplint's .hallmark/
// output never lands in a site repo. Exits 1 when a real Floor failure is left.
// Copy for CI (the brand-check GitHub Action next to this file). The original is tools/brand-check.mjs in
// Skeillebank-Group/skeillebank-marketing: change it there first, then copy it here, so both stay the same.
// Hallmark lives in tools/hallmark (git clone of github.com/nutlope/hallmark; update with git pull).
// The browser check needs Chrome and `npm i -g puppeteer-core`.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, existsSync, statSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const sloplint = join(here, 'hallmark', 'skills', 'hallmark', 'scripts', 'sloplint.mjs');
if (!existsSync(sloplint)) {
  console.error('Hallmark is missing. Run: git clone --depth 1 https://github.com/nutlope/hallmark.git tools/hallmark');
  process.exit(2);
}

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const targets = args.filter((a) => !a.startsWith('--'));
if (!targets.length) {
  console.error('usage: node tools/brand-check.mjs <site-folder | file.html> [...] [--static] [--all] [--json]');
  process.exit(2);
}

// Hallmark house rules that don't apply to our sites (agreed 25 Nov 2026):
//   20  the Hallmark stamp comment in CSS      24b spacing off a 4px grid
//   48  colour literals outside the tokens     F1  straight quotes in prose
const IGNORE_GATES = new Set(['20', '24b', '48', 'F1']);
// Files that aren't pages people read.
const IGNORE_FILES = /google[0-9a-f]+\.html$|[\\/]fonts[\\/]/i;
// Known false alarms: product and tool names in capitals, and the literal sense of "unlock".
const IGNORE_EVIDENCE = /"\.NET MAUI" typed in capitals|buzzword "unlock"/;

// A fresh folder per run, so several checks can run at once.
const work = mkdtempSync(join(tmpdir(), 'skeillebank-brand-check-'));

const lintPaths = [];
const skipped = [];
for (const t of targets) {
  const abs = resolve(t);
  const isFile = statSync(abs).isFile();
  const root = isFile ? dirname(abs) : abs;
  const name = basename(root);
  const dest = join(work, name);
  let files;
  try {
    files = execFileSync('git', ['-C', root, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch {
    files = null;
  }
  if (files && files.length) {
    for (const f of files) {
      if (f === 'CLAUDE.md') continue;
      mkdirSync(dirname(join(dest, f)), { recursive: true });
      cpSync(join(root, f), join(dest, f));
    }
  } else {
    cpSync(root, dest, { recursive: true, filter: (p) => !/[\\/](\.git|node_modules|\.hallmark)([\\/]|$)/.test(p) });
  }
  // Redirect pages (meta refresh or a script that sends the visitor elsewhere) aren't pages people read,
  // and in the browser check they would be linted as whatever site they point to. Leave them out.
  // Pages that load files from the site root (href="/site.css", as 404 pages must) can't find them when
  // opened from disk, so in the copy those links are made relative to the page.
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!/\.html$/i.test(e.name)) continue;
    const html = readFileSync(p, 'utf8');
    if (!isFile && /http-equiv=["']?refresh|location\.(replace|href\s*=)/i.test(html)) {
      renameSync(p, p + '.redirect'); skipped.push(relative(work, p)); continue;
    }
    const up = relative(dirname(p), dest).replace(/\\/g, '/');
    const prefix = up ? up + '/' : './';
    const fixed = html.replace(/\b(href|src)=(["'])\/(?!\/)/gi, `$1=$2${prefix}`);
    if (fixed !== html) writeFileSync(p, fixed);
  } };
  walk(dest);
  lintPaths.push(isFile ? join(dest, basename(abs)) : dest);
}

const sloArgs = [sloplint, ...lintPaths, '--json'];
if (!flags.has('--static')) sloArgs.push('--render');
const run = spawnSync(process.execPath, sloArgs, { cwd: work, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let report;
try {
  report = JSON.parse(run.stdout);
} catch {
  console.error(run.stderr || run.stdout || 'sloplint gave no output');
  process.exit(2);
}

// Legal pages are meant to be read in full: skip the density and layout gates there, keep the rest.
const LEGAL_PAGE = /(privacy|terms|refunds|cookies)(\.html|[\\/]index\.html)$/i;
const LAYOUT_GATES = new Set(['44c', '58', '59', '77', '78']);
const keep = (f) => flags.has('--all') || (!IGNORE_GATES.has(f.gate) && !IGNORE_FILES.test(f.file) && !IGNORE_EVIDENCE.test(f.evidence)
  && !(LEGAL_PAGE.test(f.file) && LAYOUT_GATES.has(f.gate)));
const findings = report.findings.filter(keep);
const floorFails = findings.filter((f) => f.grade === 'FAIL');

if (flags.has('--json')) {
  console.log(JSON.stringify({ summary: report.summary, findings }, null, 1));
} else {
  const order = { FAIL: 0, REFLEX: 1, WARN: 2 };
  findings.sort((a, b) => (order[a.grade] ?? 3) - (order[b.grade] ?? 3) || a.file.localeCompare(b.file) || a.line - b.line);
  let last = '';
  for (const f of findings) {
    if (f.grade !== last) { console.log(`\n${f.grade}`); last = f.grade; }
    console.log(`  [${f.gate}] ${relative(work, resolve(work, f.file)) || f.file}:${f.line}  ${f.evidence}\n        fix: ${f.fix}`);
  }
  const shots = lintPaths.map((p) => join(statSync(p).isFile() ? dirname(p) : p, '.hallmark', 'shots')).filter(existsSync);
  console.log(`\n${floorFails.length} fail, ${findings.filter((f) => f.grade === 'REFLEX').length} reflex, ${findings.filter((f) => f.grade === 'WARN').length} warn` +
    ` (${report.findings.length - findings.length} filtered as Hallmark house rules; --all shows them). Render: ${report.summary.render}.`);
  if (skipped.length) console.log(`Skipped as redirects: ${skipped.join(', ')}`);
  for (const s of shots) console.log(`Screenshots: ${s}`);
}
process.exit(floorFails.length ? 1 : 0);
