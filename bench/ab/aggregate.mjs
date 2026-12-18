// Aggregate cells.jsonl from a shell-guard benchmark run into results.json
// and results.md. Zero LLM judging: every number comes from files, checks or
// opencode.db.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const round = (value, digits = 2) => {
  if (value == null || Number.isNaN(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

export function stats(values) {
  const xs = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  const n = xs.length;
  if (!n) return { n: 0, mean: null, sd: null, min: null, max: null };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1 ? xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0;
  return { n, mean, sd: Math.sqrt(variance), min: Math.min(...xs), max: Math.max(...xs) };
}

const fmt = (value, digits = 1) => (value == null ? 'n/a' : String(round(value, digits)));
const pct = (value) => `${round((value ?? 0) * 100, 1).toFixed(1)}%`;

const GUARD_KEYS = ['rewrite/cd', 'rewrite/grep', 'rewrite/rtk', 'block/read', 'block/sed', 'block/repeat'];

export function summarizeCells(cells) {
  const arms = [...new Set(cells.map((c) => c.arm))];
  const summary = {};
  for (const arm of arms) {
    const rows = cells.filter((c) => c.arm === arm);
    const okRows = rows.filter((r) => r.status === 'ok');
    const passed = rows.filter((r) => r.pass).length;
    const tokRows = rows.filter((r) => r.tokens);
    const toolRows = rows.filter((r) => r.toolCalls);
    const guardTotals = {};
    for (const row of rows) {
      for (const [k, v] of Object.entries(row.guard?.byActionKind ?? {})) {
        guardTotals[k] = (guardTotals[k] ?? 0) + v;
      }
    }
    const byTool = {};
    for (const row of toolRows) {
      for (const [name, counts] of Object.entries(row.toolCalls.byName ?? {})) {
        byTool[name] ??= { total: 0, error: 0 };
        byTool[name].total += counts.total;
        byTool[name].error += counts.error;
      }
    }
    const statusCounts = {};
    for (const row of rows) statusCounts[row.status] = (statusCounts[row.status] ?? 0) + 1;
    const byTask = {};
    for (const row of rows) {
      byTask[row.task] ??= { n: 0, pass: 0 };
      byTask[row.task].n += 1;
      if (row.pass) byTask[row.task].pass += 1;
    }
    const stat = (values) => stats(values);
    summary[arm] = {
      cells: rows.length,
      ok: okRows.length,
      failed: rows.length - okRows.length,
      statusCounts,
      pass: passed,
      passRate: rows.length ? passed / rows.length : 0,
      passRateOk: okRows.length ? okRows.filter((r) => r.pass).length / okRows.length : 0,
      passStat: stat(rows.map((r) => (r.pass ? 1 : 0))),
      tokens: {
        input: stat(tokRows.map((r) => r.tokens.input)),
        output: stat(tokRows.map((r) => r.tokens.output)),
        reasoning: stat(tokRows.map((r) => r.tokens.reasoning)),
        cacheRead: stat(tokRows.map((r) => r.tokens.cacheRead)),
        cacheWrite: stat(tokRows.map((r) => r.tokens.cacheWrite)),
        cost: stat(tokRows.map((r) => r.tokens.cost)),
      },
      wallMs: stat(rows.map((r) => r.wallMs)),
      wallOkMs: stat(okRows.map((r) => r.wallMs)),
      toolCalls: stat(toolRows.map((r) => r.toolCalls.total)),
      toolCallTotal: toolRows.reduce((sum, r) => sum + r.toolCalls.total, 0),
      toolErrors: toolRows.reduce((sum, r) => sum + r.toolCalls.error, 0),
      shellNonZeroExit: toolRows.reduce((sum, r) => sum + r.toolCalls.shellNonZeroExit, 0),
      byTool,
      guardTotals,
      guardTotal: Object.values(guardTotals).reduce((a, b) => a + b, 0),
      guardCells: rows.filter((r) => (r.guard?.total ?? 0) > 0).length,
      byTask,
    };
  }
  return summary;
}

export function aggregate(runDir) {
  const cellsFile = path.join(runDir, 'cells.jsonl');
  const cells = fs.existsSync(cellsFile)
    ? fs
        .readFileSync(cellsFile, 'utf8')
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line))
    : [];
  const summary = summarizeCells(cells);
  const metaFile = path.join(runDir, 'meta.json');
  const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};
  const results = { runDir, generatedAt: new Date().toISOString(), model: meta.model ?? cells[0]?.model ?? null, cells: cells.length, arms: summary };
  fs.writeFileSync(path.join(runDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);

  const arms = Object.keys(summary);
  const lines = [];
  lines.push('# Shell-guard benchmark results');
  lines.push('');
  lines.push(`Run: \`${runDir}\``);
  lines.push(`Model: \`${results.model ?? 'unknown'}\``);
  lines.push(`Cells recorded: ${cells.length}`);
  lines.push('');
  lines.push('## Per-arm summary');
  lines.push('');
  lines.push('| Arm | Cells | OK | Failed | Pass | Pass rate | Mean input tok | Mean output tok | Mean reasoning tok | Mean cache read tok | Mean cache write tok | Mean cost | Mean wall s | Mean tool calls | Tool status errors | Nonzero shell exits | Guard events |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const arm of arms) {
    const s = summary[arm];
    lines.push(
      `| ${arm} | ${s.cells} | ${s.ok} | ${s.failed} | ${s.pass} | ${pct(s.passRate)} | ${fmt(s.tokens.input.mean, 0)} | ${fmt(s.tokens.output.mean, 1)} | ${fmt(s.tokens.reasoning.mean, 1)} | ${fmt(s.tokens.cacheRead.mean, 0)} | ${fmt(s.tokens.cacheWrite.mean, 0)} | ${fmt(s.tokens.cost.mean, 5)} | ${fmt(s.wallMs.mean / 1000, 2)} | ${fmt(s.toolCalls.mean, 2)} | ${s.toolErrors} | ${s.shellNonZeroExit} | ${s.guardTotal} |`,
    );
  }
  lines.push('');
  lines.push('## Variance (sample standard deviation across cells)');
  lines.push('');
  lines.push('| Arm | SD pass | SD input tok | SD output tok | SD reasoning tok | SD cache read tok | SD cost | SD wall s | SD tool calls |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const arm of arms) {
    const s = summary[arm];
    lines.push(
      `| ${arm} | ${fmt(s.passStat.sd, 3)} | ${fmt(s.tokens.input.sd, 0)} | ${fmt(s.tokens.output.sd, 1)} | ${fmt(s.tokens.reasoning.sd, 1)} | ${fmt(s.tokens.cacheRead.sd, 0)} | ${fmt(s.tokens.cost.sd, 5)} | ${fmt(s.wallMs.sd / 1000, 2)} | ${fmt(s.toolCalls.sd, 2)} |`,
    );
  }
  lines.push('');
  lines.push('## Guard events by action/kind (total across cells)');
  lines.push('');
  lines.push('| Arm | Cells with events | Total | rewrite/cd | rewrite/grep | rewrite/rtk | block/read | block/sed | block/repeat |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const arm of arms) {
    const s = summary[arm];
    const g = (key) => s.guardTotals[key] ?? 0;
    lines.push(`| ${arm} | ${s.guardCells} | ${s.guardTotal} | ${GUARD_KEYS.map((k) => g(k)).join(' | ')} |`);
  }
  lines.push('');
  lines.push('## Pass by task');
  lines.push('');
  const tasks = [...new Set(cells.map((c) => c.task))];
  lines.push(`| Task | ${arms.join(' | ')} |`);
  lines.push(`| --- | ${arms.map(() => '---:').join(' | ')} |`);
  for (const task of tasks) {
    lines.push(
      `| ${task} | ${arms.map((arm) => {
        const t = summary[arm].byTask[task];
        return t ? `${t.pass}/${t.n}` : '0/0';
      }).join(' | ')} |`,
    );
  }
  const notOk = cells.filter((c) => c.status !== 'ok');
  if (notOk.length) {
    lines.push('');
    lines.push('## Cells that did not complete');
    lines.push('');
    lines.push('| Arm | Task | Rep | Status | Attempts | Reason |');
    lines.push('| --- | --- | ---: | --- | ---: | --- |');
    for (const c of notOk) {
      lines.push(`| ${c.arm} | ${c.task} | ${c.rep} | ${c.status} | ${c.attempts} | ${c.check?.reason ?? ''} |`);
    }
  }
  const md = `${lines.join('\n')}\n`;
  fs.writeFileSync(path.join(runDir, 'results.md'), md);
  console.log(md);
  return results;
}

const main = () => {
  const [runDir] = process.argv.slice(2);
  if (!runDir) {
    console.error('usage: node aggregate.mjs <run-dir>');
    process.exit(1);
  }
  aggregate(path.resolve(runDir));
};

if (path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1] ?? '')) {
  main();
}
