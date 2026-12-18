// Model-driven A/B benchmark for opencode-shell-guard.
// Builds three OpenCode v2 config replicas, runs deterministic tasks in fresh
// fixture copies, records pass/fail, tokens, wall time, tool calls and guard
// events, then calls aggregate.mjs.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { aggregate } from './aggregate.mjs';
import { FIXTURES, HERE, TASKS } from './tasks.mjs';

const PLUGIN_ROOT = path.resolve(HERE, '../..');
const REPO_ROOT = path.resolve(PLUGIN_ROOT, '../..');
const HARNESS_DIR = path.join(REPO_ROOT, 'harness');
const ORIGINAL_XDG = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const LIVE_CONFIG = path.join(ORIGINAL_XDG, 'opencode/opencode.jsonc');
const DB_PATH = path.join(os.homedir(), '.local/share/opencode/opencode.db');
const OPENCODE =
  process.env.OPENCODE_BIN ||
  (fs.existsSync(path.join(os.homedir(), '.opencode/bin/opencode'))
    ? path.join(os.homedir(), '.opencode/bin/opencode')
    : 'opencode');

export const ALL_ARMS = ['base', 'harness', 'harness+guard'];

const slug = (arm) => arm.replace('+', '_');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rel = (runDir, file) => path.relative(runDir, file);

const liveConfig = () => {
  if (!fs.existsSync(LIVE_CONFIG)) throw new Error(`no live config at ${LIVE_CONFIG}`);
  const stripped = fs
    .readFileSync(LIVE_CONFIG, 'utf8')
    .split(/\r?\n/)
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n')
    .replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(stripped);
};

let model = process.env.BENCH_MODEL || 'opencode-go/deepseek-v4.1-flash';
let reps = 3;
let timeoutSec = Number(process.env.BENCH_TIMEOUT || 180);
let retries = Number(process.env.BENCH_RETRIES || 4);
let retryWait = Number(process.env.BENCH_RETRY_WAIT || 15);
let tasksFilter = null;
let armsFilter = null;
let runDirArg = '';

const usage = () => {
  console.log(`usage: node bench/ab/run.mjs [reps] [options]

  reps                 repetitions per task per arm (default 3; 0 builds replicas only)
  --model MODEL        model id (default ${model})
  --tasks a,b          comma-separated task names (default all)
  --arms a,b           comma-separated arm names: ${ALL_ARMS.join(', ')}
  --run-dir DIR        reuse or create an exact run directory (resumable)
  --timeout SEC        per opencode run timeout (default ${timeoutSec})
  --retries N          attempts per cell (default ${retries})
  --retry-wait SEC     base backoff between attempts (default ${retryWait})

Environment: BENCH_MODEL, BENCH_TIMEOUT, BENCH_RETRIES, BENCH_RETRY_WAIT, OPENCODE_BIN`);
};

const args = process.argv.slice(2);
while (args.length) {
  const arg = args.shift();
  if (/^[0-9]+$/.test(arg)) reps = Number(arg);
  else if (arg === '--model') model = args.shift();
  else if (arg === '--tasks') tasksFilter = args.shift().split(',').filter(Boolean);
  else if (arg === '--arms') armsFilter = args.shift().split(',').filter(Boolean);
  else if (arg === '--run-dir') runDirArg = args.shift();
  else if (arg === '--timeout') timeoutSec = Number(args.shift());
  else if (arg === '--retries') retries = Number(args.shift());
  else if (arg === '--retry-wait') retryWait = Number(args.shift());
  else if (arg === '-h' || arg === '--help') {
    usage();
    process.exit(0);
  } else {
    console.error(`unknown argument: ${arg}`);
    usage();
    process.exit(1);
  }
}

const selectedTasks = tasksFilter ? TASKS.filter((t) => tasksFilter.includes(t.name)) : TASKS;
const selectedArms = armsFilter ? ALL_ARMS.filter((a) => armsFilter.includes(a)) : ALL_ARMS;
if (!selectedTasks.length) throw new Error(`no matching tasks; known: ${TASKS.map((t) => t.name).join(', ')}`);
if (!selectedArms.length || selectedArms.length !== (armsFilter?.length ?? selectedArms.length)) {
  throw new Error(`unknown arm; known: ${ALL_ARMS.join(', ')}`);
}

const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
const runDir = runDirArg ? path.resolve(runDirArg) : path.join(HERE, 'runs', timestamp);
fs.mkdirSync(runDir, { recursive: true });
// Fixture copies live in /tmp, not under the repository, so opencode cannot
// walk up and load a parent AGENTS.md or config as project instructions.
const TEMP_ROOT = path.join(os.tmpdir(), 'opencode-shell-guard-bench', path.basename(runDir));
const retriesLog = path.join(runDir, 'retries.log');
fs.appendFileSync(retriesLog, '');

const providers = liveConfig().providers?.['opencode-go'] ?? {};
const permissions = ['read', 'glob', 'grep', 'list', 'edit', 'write', 'shell', 'mcp.use'].map((action) => ({
  action,
  resource: '*',
  effect: 'allow',
}));

function configFor(arm, logPath, stubs) {
  const cfg = {
    $schema: 'https://opencode.ai/config.json',
    model,
    providers: { 'opencode-go': providers },
    permissions,
    policies: [{ action: 'mcp.use', resource: '*', effect: 'allow' }],
    mcp: { servers: { ...(stubs ?? {}) } },
  };
  if (arm === 'harness') {
    cfg.plugins = [{ package: './plugins/opencode-harness', options: { disabled: ['shell-guard'], log: false } }];
  } else if (arm === 'harness+guard') {
    cfg.plugins = [
      { package: './plugins/opencode-harness', options: { disabled: ['shell-guard'], log: false } },
      { package: './plugins/opencode-shell-guard', options: { log: logPath } },
    ];
  }
  return cfg;
}

function materialize(xdgDir, arm, logPath, stubs) {
  const opencodeDir = path.join(xdgDir, 'opencode');
  const pluginsDir = path.join(opencodeDir, 'plugins');
  fs.mkdirSync(pluginsDir, { recursive: true });
  if (arm !== 'base') fs.symlinkSync(HARNESS_DIR, path.join(pluginsDir, 'opencode-harness'), 'dir');
  if (arm === 'harness+guard') fs.symlinkSync(PLUGIN_ROOT, path.join(pluginsDir, 'opencode-shell-guard'), 'dir');
  fs.writeFileSync(path.join(opencodeDir, 'opencode.jsonc'), `${JSON.stringify(configFor(arm, logPath, stubs), null, 2)}\n`);
}

const cleanEnv = (xdg) => ({ ...process.env, XDG_CONFIG_HOME: xdg, OPENCODE_PLUGIN_LOG: '' });

function debugConfig(xdgDir) {
  const res = spawnSync(OPENCODE, ['--standalone', 'debug', 'config'], {
    cwd: '/tmp',
    env: cleanEnv(xdgDir),
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error(`debug config failed for ${xdgDir}: exit ${res.status} ${String(res.stderr || '').slice(0, 300)}`);
  return JSON.parse(res.stdout);
}

function enabledMcpNames(debugJson) {
  const docs = (Array.isArray(debugJson) ? debugJson : [debugJson]).map((d) => d.info ?? d);
  const names = new Set();
  for (const info of docs) {
    for (const [key, value] of Object.entries(info.mcp ?? {})) {
      if (key === 'servers' && value && typeof value === 'object') {
        for (const [name, server] of Object.entries(value)) if (server && server.disabled !== true) names.add(name);
      } else if (value && typeof value === 'object' && value.disabled !== true) {
        names.add(key);
      }
    }
  }
  return [...names];
}

function buildArmTemplate(arm) {
  const xdgDir = path.join(runDir, 'arms', slug(arm));
  const logPath = arm === 'harness+guard' ? path.join(xdgDir, 'template-guard.jsonl') : null;
  let stubs = {};
  fs.rmSync(xdgDir, { recursive: true, force: true });
  materialize(xdgDir, arm, logPath, stubs);
  let dbg = debugConfig(xdgDir);
  let enabled = enabledMcpNames(dbg);
  if (enabled.length) {
    stubs = Object.fromEntries(enabled.map((name) => [name, { type: 'local', command: ['true'], disabled: true }]));
    fs.rmSync(xdgDir, { recursive: true, force: true });
    materialize(xdgDir, arm, logPath, stubs);
    dbg = debugConfig(xdgDir);
    enabled = enabledMcpNames(dbg);
    if (enabled.length) throw new Error(`${arm}: MCPs still enabled: ${enabled.join(', ')}`);
  }
  fs.mkdirSync(path.join(runDir, 'cache'), { recursive: true });
  fs.writeFileSync(path.join(runDir, 'cache', `${slug(arm)}.debug.json`), `${JSON.stringify(dbg, null, 2)}\n`);
  console.log(`verify ${arm}: MCP enabled none, plugins ${(configFor(arm, logPath, stubs).plugins ?? []).length}`);
  return { xdgDir, stubs };
}

function copyFixture(task, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(path.join(FIXTURES, task), dest, { recursive: true });
}

function sessionIdFrom(stdout) {
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      if (typeof j.sessionID === 'string' && j.sessionID.startsWith('ses_')) return j.sessionID;
      if (typeof j.part?.sessionID === 'string' && j.part.sessionID.startsWith('ses_')) return j.part.sessionID;
    } catch {
      // partial line from a killed run
    }
  }
  return null;
}

function metricsFor(sessionId) {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const session = db
      .prepare(
        'SELECT tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, cost, model FROM session_v2 WHERE id = ?',
      )
      .get(sessionId);
    if (!session) return null;
    const parts = db.prepare("SELECT data FROM session_part WHERE session_id = ? AND type = 'tool'").all(sessionId);
    const byName = {};
    let total = 0;
    let errors = 0;
    let shellNonZeroExit = 0;
    for (const part of parts) {
      let j;
      try {
        j = JSON.parse(part.data);
      } catch {
        continue;
      }
      const name = j.name || 'unknown';
      byName[name] ??= { total: 0, error: 0 };
      byName[name].total += 1;
      total += 1;
      if (j.state?.status === 'error') {
        byName[name].error += 1;
        errors += 1;
      }
      if (name === 'shell') {
        const exit = j.state?.metadata?.exit;
        if (typeof exit === 'number' && exit !== 0) shellNonZeroExit += 1;
      }
    }
    return {
      sessionModel: typeof session.model === 'string' ? session.model : null,
      tokens: {
        input: session.tokens_input ?? 0,
        output: session.tokens_output ?? 0,
        reasoning: session.tokens_reasoning ?? 0,
        cacheRead: session.tokens_cache_read ?? 0,
        cacheWrite: session.tokens_cache_write ?? 0,
        cost: session.cost ?? 0,
      },
      toolCalls: { total, error: errors, byName, shellNonZeroExit },
    };
  } finally {
    db.close();
  }
}

function guardEvents(file) {
  const counts = {};
  let total = 0;
  if (!file || !fs.existsSync(file)) return { total, byActionKind: counts };
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e.plugin !== 'opencode-shell-guard') continue;
      const key = `${e.action}/${e.kind}`;
      counts[key] = (counts[key] ?? 0) + 1;
      total += 1;
    } catch {
      // ignore a truncated line
    }
  }
  return { total, byActionKind: counts };
}

async function runCell(arm, template, task, rep) {
  const cellDir = path.join(runDir, 'cells', slug(arm), `${task.name}-${rep}`);
  fs.rmSync(cellDir, { recursive: true, force: true });
  fs.mkdirSync(cellDir, { recursive: true });
  const workDir = path.join(TEMP_ROOT, slug(arm), `${task.name}-${rep}`);
  const configDir = path.join(cellDir, 'config');
  const startedAt = new Date().toISOString();

  let attempts = 0;
  let status = 'failed_error';
  let lastWall = 0;
  let lastSession = null;
  let lastOut = null;
  let lastErr = null;
  let lastGuard = null;
  let runOk = false;

  for (let attempt = 1; attempt <= retries; attempt += 1) {
    attempts = attempt;
    copyFixture(task.name, workDir);
    const guardPath = arm === 'harness+guard' ? path.join(cellDir, `guard.attempt${attempt}.jsonl`) : null;
    fs.rmSync(configDir, { recursive: true, force: true });
    fs.mkdirSync(configDir, { recursive: true });
    materialize(configDir, arm, guardPath, template.stubs);

    const outFile = path.join(cellDir, `out.attempt${attempt}.jsonl`);
    const errFile = path.join(cellDir, `err.attempt${attempt}.log`);
    const started = Date.now();
    const res = spawnSync(
      'timeout',
      ['--kill-after=10s', `${timeoutSec}s`, OPENCODE, '--standalone', 'run', '--archived', '--format', 'json', '-m', model, task.prompt],
      {
        cwd: workDir,
        env: cleanEnv(configDir),
        encoding: 'utf8',
        timeout: (timeoutSec + 20) * 1000,
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    lastWall = Date.now() - started;
    const stdout = res.stdout ?? '';
    const stderr = (res.stderr ?? '') + (res.error ? `\nspawn error: ${res.error.message}\n` : '');
    fs.writeFileSync(outFile, stdout);
    fs.writeFileSync(errFile, stderr);
    lastOut = outFile;
    lastErr = errFile;
    lastGuard = guardPath;
    lastSession = sessionIdFrom(stdout);
    const timedOut = res.status === 124 || res.status === 137;
    runOk = res.status === 0 && Boolean(lastSession);
    if (runOk) {
      status = 'ok';
      break;
    }
    status = timedOut ? 'failed_timeout' : 'failed_error';
    const why = `exit=${res.status} timedOut=${timedOut} session=${lastSession ?? 'none'}`;
    if (attempt < retries) {
      const wait = retryWait * 2 ** (attempt - 1);
      fs.appendFileSync(retriesLog, `${new Date().toISOString()} retry ${arm}/${task.name}-${rep} attempt=${attempt}/${retries} ${why} wait=${wait}s\n`);
      console.log(`  retry ${arm}/${task.name}-${rep} attempt ${attempt}/${retries}: ${why}, wait ${wait}s`);
      await sleep(wait * 1000);
    } else {
      fs.appendFileSync(retriesLog, `${new Date().toISOString()} FAILED ${arm}/${task.name}-${rep} attempts=${retries} ${why}\n`);
    }
  }

  let check;
  if (fs.existsSync(workDir)) check = task.check(workDir);
  else check = { pass: false, reason: 'work directory missing' };
  const metrics = lastSession ? metricsFor(lastSession) : null;
  const pass = runOk && check.pass;
  const finishedAt = new Date().toISOString();
  const record = {
    arm,
    task: task.name,
    rep,
    model,
    status,
    attempts,
    wallMs: lastWall,
    runOk,
    pass,
    check,
    sessionId: lastSession,
    sessionModel: metrics?.sessionModel ?? null,
    tokens: metrics?.tokens ?? null,
    toolCalls: metrics?.toolCalls ?? null,
    guard: guardEvents(lastGuard),
    guardLog: lastGuard ? rel(runDir, lastGuard) : null,
    transcript: lastOut ? rel(runDir, lastOut) : null,
    stderrLog: lastErr ? rel(runDir, lastErr) : null,
    workDir,
    startedAt,
    finishedAt,
  };
  const guardSummary = Object.entries(record.guard.byActionKind)
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  console.log(
    `${pass ? 'PASS' : 'FAIL'} ${arm.padEnd(13)} ${task.name}-${rep} ${status} ${lastWall}ms tokens=${
      metrics ? `${metrics.tokens.input}/${metrics.tokens.output}/${metrics.tokens.cacheRead}` : 'none'
    } tools=${metrics?.toolCalls.total ?? 0} toolErr=${metrics?.toolCalls.error ?? 0}${
      guardSummary ? ` guard=[${guardSummary}]` : ''
    }`,
  );
  return record;
}

function loadRecords(file) {
  const map = new Map();
  if (!fs.existsSync(file)) return map;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      map.set(`${r.arm}|${r.task}|${r.rep}`, r);
    } catch {
      // ignore a partial line
    }
  }
  return map;
}

const cellsFile = path.join(runDir, 'cells.jsonl');
const records = loadRecords(cellsFile);
const writeRecords = () => {
  fs.writeFileSync(cellsFile, [...records.values()].map((r) => JSON.stringify(r)).join('\n') + (records.size ? '\n' : ''));
};

const metaFile = path.join(runDir, 'meta.json');
if (!fs.existsSync(metaFile)) {
  fs.writeFileSync(
    metaFile,
    `${JSON.stringify({ model, reps, tasks: selectedTasks.map((t) => t.name), arms: selectedArms, timeoutSec, retries, retryWait, startedAt: new Date().toISOString() }, null, 2)}\n`,
  );
}

console.log(`run: ${runDir}`);
console.log(`model: ${model}, tasks: ${selectedTasks.map((t) => t.name).join(',')}, arms: ${selectedArms.join(',')}, reps: ${reps}`);

const templates = {};
for (const arm of selectedArms) templates[arm] = buildArmTemplate(arm);
if (reps === 0) {
  console.log('reps=0: replicas built and verified, no runs.');
  process.exit(0);
}

let failed = 0;
for (let rep = 1; rep <= reps; rep += 1) {
  for (const task of selectedTasks) {
    for (const arm of selectedArms) {
      const key = `${arm}|${task.name}|${rep}`;
      const existing = records.get(key);
      if (existing?.status === 'ok') {
        console.log(`skip ${arm}/${task.name}-${rep} (already ok)`);
        continue;
      }
      records.delete(key);
      const record = await runCell(arm, templates[arm], task, rep);
      records.set(key, record);
      writeRecords();
      if (!record.pass) failed += 1;
    }
  }
}

aggregate(runDir);
console.log(failed ? `done: ${failed} cell(s) did not pass` : 'done: all cells passed');
