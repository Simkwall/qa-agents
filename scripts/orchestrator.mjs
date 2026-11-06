#!/usr/bin/env node
// Sequential, resumable converter pipeline around headless Gemini CLI.
// No dependencies. Node >= 20. Run inside WSL/Linux.
//
//   node scripts/orchestrator.mjs init   --target kotlin
//   node scripts/orchestrator.mjs status --target kotlin
//   node scripts/orchestrator.mjs run    --target kotlin [--limit 5] [--filter login] [--stage all|convert|verify|review] [--dry-run]
//   node scripts/orchestrator.mjs reset  --target kotlin (--id <id> | --status needs_human)
//   node scripts/orchestrator.mjs pr     --target kotlin [--push]
//   any command accepts --config <path> to use another config file.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TERMINAL = new Set(['done', 'needs_human']);

const die = (msg) => { console.error(`error: ${msg}`); process.exit(1); };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- args / env / config ----------
function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = { _: cmd };
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) continue;
    const k = rest[i].slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) opts[k] = true;
    else { opts[k] = next; i++; }
  }
  return opts;
}

function loadEnv() {
  const f = path.join(ROOT, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function loadConfig(opts) {
  const cfgPath = opts.config ? path.resolve(String(opts.config)) : path.join(ROOT, 'config/pipeline.config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const target = cfg.targets[opts.target];
  if (!target) die(`Unknown target "${opts.target}". Available: ${Object.keys(cfg.targets).join(', ')}`);
  cfg.sourceRoot = path.resolve(ROOT, cfg.source.root);
  target.rootAbs = path.resolve(ROOT, target.root);
  cfg.manifestDirAbs = path.resolve(ROOT, cfg.manifestDir || 'manifest');
  return { cfg, target, name: opts.target };
}

// ---------- manifest ----------
const manifestPath = (ctx) => path.join(ctx.cfg.manifestDirAbs, `${ctx.name}.json`);
function loadManifest(ctx) {
  const p = manifestPath(ctx);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : { target: ctx.name, units: [] };
}
function saveManifest(ctx, m) {
  fs.mkdirSync(ctx.cfg.manifestDirAbs, { recursive: true });
  fs.writeFileSync(manifestPath(ctx), JSON.stringify(m, null, 2) + '\n');
}
const touch = (u, patch) => Object.assign(u, patch, { updatedAt: new Date().toISOString() });

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules', 'build', 'target', '.gradle', 'out', '.idea'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function targetRel(srcRel, kind, target) {
  const l = target.layout[kind] || target.layout.default;
  if (!l) die(`no layout for kind "${kind}" and no layout.default`);
  const posix = srcRel.split(path.sep).join('/');
  const mapped = posix.includes(l.from) ? posix.replace(l.from, l.to) : `${l.to}/${posix}`;
  return mapped.replace(/\.java$/, '') + l.ext;
}

function cmdInit(ctx) {
  const { cfg, target } = ctx;
  if (!fs.existsSync(cfg.sourceRoot)) die(`source root not found: ${cfg.sourceRoot}`);
  const groups = cfg.source.groups.map((g, order) => ({ ...g, order, re: new RegExp(g.regex) }));
  const m = loadManifest(ctx);
  const known = new Set(m.units.map((u) => u.id));
  let added = 0;
  for (const abs of walk(cfg.sourceRoot).sort()) {
    const g = groups.find((x) => x.re.test(path.basename(abs)));
    if (!g) continue;
    const rel = path.relative(cfg.sourceRoot, abs).split(path.sep).join('/');
    const id = rel.replace(/\.java$/, '');
    if (known.has(id)) continue;
    m.units.push({
      id, kind: g.kind, order: g.order, source: rel, target: targetRel(rel, g.kind, target),
      status: 'todo', attempts: 0, sourcePassed: null, testCount: null, review: null,
      requirement: null, lastError: null, updatedAt: new Date().toISOString(),
    });
    added++;
  }
  saveManifest(ctx, m);
  log(`manifest ${ctx.name}: ${m.units.length} units (${added} new)`);
}

function cmdStatus(ctx) {
  const m = loadManifest(ctx);
  const counts = {};
  for (const u of m.units) counts[u.status] = (counts[u.status] || 0) + 1;
  console.log(`target: ${ctx.name}, units: ${m.units.length}`);
  for (const [s, n] of Object.entries(counts)) console.log(`  ${s.padEnd(12)} ${n}`);
  const attention = m.units.filter((u) => u.status === 'needs_human');
  if (attention.length) {
    console.log('\nneeds_human:');
    for (const u of attention) console.log(`  - ${u.id}: ${(u.lastError || '').split('\n')[0].slice(0, 140)}`);
  }
}

function cmdReset(ctx, opts) {
  if (!opts.id && !opts.status) die('reset needs --id <id> or --status <status>');
  const m = loadManifest(ctx);
  let n = 0;
  for (const u of m.units) {
    if ((opts.id && u.id === opts.id) || (opts.status && u.status === opts.status)) {
      touch(u, { status: 'todo', attempts: 0, lastError: null, review: null, sourcePassed: null });
      n++;
    }
  }
  saveManifest(ctx, m);
  log(`reset ${n} unit(s)`);
}

// ---------- helpers: prompts, gemini, shell ----------
const render = (tpl, vars) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''));
const readPrompt = (n) => fs.readFileSync(path.join(ROOT, 'prompts', `${n}.md`), 'utf8');

function extractJson(text) {
  if (!text) return null;
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
}

function gemini(ctx, prompt, { approvalMode, dryRun, label }) {
  const { cfg, target } = ctx;
  const args = ['-p', prompt, '--output-format', 'json', '--approval-mode', approvalMode,
    '--include-directories', cfg.sourceRoot, '--include-directories', target.rootAbs];
  if (cfg.gemini.model) args.push('-m', cfg.gemini.model);
  if (dryRun) {
    log(`[dry-run] ${label}: ${cfg.gemini.bin} ${args.filter((a) => a !== prompt).join(' ')}\n--- prompt ---\n${prompt}\n--------------`);
    return { ok: true, json: null, dry: true };
  }
  const r = spawnSync(cfg.gemini.bin, args, {
    cwd: ROOT, encoding: 'utf8', timeout: cfg.gemini.timeoutMin * 60_000, maxBuffer: 64 * 1024 * 1024, env: process.env,
  });
  if (r.error || r.status !== 0) return { ok: false, error: (r.error?.message || r.stderr || r.stdout || '').slice(-2000), json: null };
  let text = r.stdout;
  try { const o = JSON.parse(r.stdout); if (typeof o.response === 'string') text = o.response; } catch { /* plain text */ }
  return { ok: true, json: extractJson(text), raw: text };
}

function sh(cmd, cwd, tail, dryRun) {
  if (dryRun) { log(`[dry-run] (cd ${cwd} && ${cmd})`); return { ok: true, out: '' }; }
  const r = spawnSync(cmd, { shell: true, cwd, encoding: 'utf8', timeout: 20 * 60_000, maxBuffer: 64 * 1024 * 1024, env: process.env });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  return { ok: r.status === 0, out: out.slice(-tail) };
}

const fill = (cmd, file) => cmd
  .replaceAll('{file}', file)
  .replaceAll('{class}', path.basename(file).split('.')[0]);

// ---------- state machine ----------
// todo -> converted -> verified -> done ; any step may end in needs_human.
function processUnit(ctx, m, u, stage, dryRun) {
  const { cfg, target } = ctx;
  const max = cfg.limits.maxAttempts;
  const tail = cfg.limits.errorTailChars;
  const vars = {
    skill: target.skill, stack: ctx.name, kind: u.kind,
    sourceAbs: path.join(cfg.sourceRoot, u.source), targetAbs: path.join(target.rootAbs, u.target),
    sourceRoot: cfg.sourceRoot, targetRoot: target.rootAbs,
  };
  const want = (s) => stage === 'all' || stage === s;
  const save = () => { if (!dryRun) saveManifest(ctx, m); };
  const escalate = (msg) => {
    touch(u, { status: 'needs_human', lastError: msg }); save();
    log(`  -> needs_human: ${msg.split('\n')[0].slice(0, 160)}`);
  };

  // Calls the writing agent. Returns 'ok' | 'retry' | 'stop'.
  const callWriter = (promptName, extra) => {
    if (u.attempts >= max) { escalate(`max attempts (${max}) reached. Last: ${u.lastError || 'n/a'}`); return 'stop'; }
    u.attempts++;
    const res = gemini(ctx, render(readPrompt(promptName), { ...vars, ...extra, attempt: u.attempts }),
      { approvalMode: cfg.gemini.writeApprovalMode, dryRun, label: `${promptName} ${u.id}` });
    if (res.dry) return 'stop';
    if (!res.ok) { touch(u, { lastError: `gemini failed: ${res.error}` }); save(); return 'retry'; }
    if (res.json?.status === 'blocked') {
      escalate(`blocked: missing=${JSON.stringify(res.json.missing || [])} ${res.json.notes || ''}`);
      return 'stop';
    }
    if (!res.json) { touch(u, { lastError: `unparsable reply: ${(res.raw || '').slice(0, 300)}` }); save(); return 'retry'; }
    touch(u, { status: 'converted', lastError: null, testCount: res.json.testCount ?? u.testCount }); save();
    return 'ok';
  };

  for (let guard = 0; guard < 30 && !TERMINAL.has(u.status); guard++) {
    if (u.status === 'todo') {
      if (!want('convert')) return;
      if (callWriter('convert', {}) === 'stop') return;
      continue;
    }

    if (u.status === 'converted') {
      if (!want('verify')) return;
      if (u.kind === 'test' && cfg.sourceVerify?.test && u.sourcePassed == null) {
        const r = sh(fill(cfg.sourceVerify.test, u.source), cfg.sourceRoot, tail, dryRun);
        if (dryRun) return;
        touch(u, { sourcePassed: r.ok }); save();
        if (!r.ok) return escalate(`source baseline test fails, cannot establish equivalence:\n${r.out}`);
      }
      const steps = [['compile', target.verify.compile], ['test', u.kind === 'test' ? target.verify.test : null]].filter(([, c]) => c);
      let failed = null;
      for (const [kind, cmd] of steps) {
        const r = sh(fill(cmd, u.target), target.rootAbs, tail, dryRun);
        if (!r.ok) { failed = { kind, out: r.out }; break; }
      }
      if (dryRun) return;
      if (failed) {
        touch(u, { lastError: `${failed.kind} failed:\n${failed.out}` }); save();
        log(`  ${u.id}: ${failed.kind} failed (attempt ${u.attempts}/${max})`);
        if (callWriter('fix', { failKind: failed.kind, details: failed.out }) === 'stop') return;
        continue;
      }
      touch(u, { status: 'verified', lastError: null }); save();
      continue;
    }

    if (u.status === 'verified') {
      if (!want('review')) return;
      const requirementBlock = u.requirement ? `- Requirement / acceptance criteria:\n${u.requirement}` : '';
      const res = gemini(ctx, render(readPrompt('review'), { ...vars, requirementBlock }),
        { approvalMode: cfg.gemini.reviewApprovalMode, dryRun, label: `review ${u.id}` });
      if (dryRun) return;
      if (!res.ok || !res.json?.verdict) return escalate(`review call failed: ${res.error || (res.raw || '').slice(0, 300)}`);
      const issues = res.json.issues || [];
      const blocking = issues.some((i) => ['blocker', 'major'].includes(i.severity));
      touch(u, { review: { ...res.json, at: new Date().toISOString() } });
      if (res.json.verdict === 'approve' && !blocking) { touch(u, { status: 'done' }); save(); log(`  ${u.id}: done`); return; }
      const details = JSON.stringify(issues, null, 2);
      touch(u, { status: 'converted', lastError: `review requested changes:\n${details}` }); save();
      log(`  ${u.id}: review requested changes (${issues.length} issue(s))`);
      if (callWriter('fix', { failKind: 'review', details }) === 'stop') return;
      continue;
    }
  }
}

function cmdRun(ctx, opts) {
  const stage = opts.stage || 'all';
  const dryRun = !!opts['dry-run'];
  if (!['all', 'convert', 'verify', 'review'].includes(stage)) die('bad --stage');
  const m = loadManifest(ctx);
  if (!m.units.length) die('manifest is empty; run init first');
  // pages first, then tests (group order), stable by id inside a group
  let queue = m.units.filter((u) => !TERMINAL.has(u.status))
    .sort((a, b) => (a.order - b.order) || a.id.localeCompare(b.id));
  if (opts.filter) queue = queue.filter((u) => u.id.toLowerCase().includes(String(opts.filter).toLowerCase()));
  if (opts.limit) queue = queue.slice(0, Number(opts.limit));
  log(`target=${ctx.name} stage=${stage} units=${queue.length}${dryRun ? ' (dry-run)' : ''}`);
  for (const u of queue) {
    log(`> ${u.id} [${u.kind}/${u.status}]`);
    processUnit(ctx, m, u, stage, dryRun);
  }
  cmdStatus(ctx);
}

// ---------- git / PR ----------
function run(bin, args, cwd) {
  const r = spawnSync(bin, args, { cwd, encoding: 'utf8', env: process.env });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

function cmdPr(ctx, opts) {
  const { cfg, target, name } = ctx;
  const m = loadManifest(ctx);
  const done = m.units.filter((u) => u.status === 'done');
  if (!done.length) die('no units with status done');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const branch = `${cfg.git.branchPrefix}/${name}-${stamp}`;
  if (cfg.git.protectedBranches.includes(branch)) die('refusing protected branch');
  const steps = [
    ['checkout', '-b', branch],
    ['add', '--', ...done.map((u) => u.target)],
    ['commit', '-m', `Convert ${done.length} file(s) to ${name} (automated)`],
  ];
  for (const s of steps) { const r = run('git', s, target.rootAbs); if (!r.ok) die(`git ${s[0]} failed:\n${r.out}`); }
  log(`committed ${done.length} file(s) on branch ${branch}`);
  if (!opts.push) return log('not pushed. Re-run with --push to push the branch and open a PR (needs gh auth).');
  let r = run('git', ['push', '-u', 'origin', branch], target.rootAbs);
  if (!r.ok) die(r.out);
  const body = [`Automated conversion from ${cfg.source.stack} to ${name}.`, '', `Converted, verified and reviewed: ${done.length}`,
    ...done.map((u) => `- ${u.id} (${u.kind})`)].join('\n');
  r = run('gh', ['pr', 'create', '--title', `Convert tests to ${name}`, '--body', body], target.rootAbs);
  log(r.ok ? r.out : `gh pr create failed: ${r.out}`);
}

// ---------- main ----------
loadEnv();
const opts = parseArgs(process.argv.slice(2));
if (!opts._ || !opts.target) die('usage: orchestrator.mjs <init|status|run|reset|pr> --target <kotlin|ts> [options]');
const ctx = loadConfig(opts);
const table = {
  init: () => cmdInit(ctx), status: () => cmdStatus(ctx), run: () => cmdRun(ctx, opts),
  reset: () => cmdReset(ctx, opts), pr: () => cmdPr(ctx, opts),
};
(table[opts._] || (() => die(`unknown command ${opts._}`)))();
