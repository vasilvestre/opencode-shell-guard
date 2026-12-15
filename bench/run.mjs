// Deterministic bench for shell-guard: drives the real create.before hook on
// one representative command per rule, checks the emitted action, and prints
// latency. No command is executed; the hook only rewrites text.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import plugin from '../index.js'

const fixtures = readFileSync(new URL('./fixtures.jsonl', import.meta.url), 'utf8')
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => JSON.parse(line))

const folder = mkdtempSync(join(tmpdir(), 'shell-guard-bench-'))
const logFile = join(folder, 'metrics.jsonl')

let hook
const ctx = {
  options: { log: logFile },
  location: { directory: '/repo' },
  shell: {
    hook: async (name, callback) => {
      if (name === 'create.before') hook = callback
      return { dispose: async () => {} }
    },
  },
}
await plugin.setup(ctx)
assert.equal(typeof hook, 'function', 'create.before must be registered')

function readEvents() {
  try {
    return readFileSync(logFile, 'utf8')
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

const started = performance.now()
const results = []
for (const fixture of fixtures) {
  const before = readEvents().length
  hook({ command: fixture.command, cwd: fixture.cwd })
  const emitted = readEvents().slice(before)
  results.push({ fixture, emitted })
}
// The 4th identical command in a row is blocked.
let last
let repeatEmitted = []
for (let i = 0; i < 4; i++) {
  const before = readEvents().length
  last = { command: 'git status bench', cwd: '/repo' }
  hook(last)
  if (i === 3) repeatEmitted = readEvents().slice(before)
}
const elapsed = performance.now() - started
const events = readEvents()
rmSync(folder, { recursive: true, force: true })

const hasRtk = spawnSync('rtk', ['--version'], { stdio: 'ignore' }).status === 0
if (!hasRtk) console.log('rtk is not installed: checks that need it are skipped, the rest still run.\n')

let failures = 0
for (const { fixture, emitted } of results) {
  const rtkSkipped = fixture.expect?.kind === 'rtk' && !hasRtk
  const ok = rtkSkipped
    ? true
    : fixture.expect
      ? emitted.some((e) => e.action === fixture.expect.action && e.kind === fixture.expect.kind)
      : emitted.length === 0
  if (!ok) failures++
  const actual = emitted.map((e) => `${e.action}/${e.kind}`).join(', ') || 'unchanged'
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${fixture.name.padEnd(32)} ${rtkSkipped ? 'skipped (no rtk)' : actual}`)
}
const repeatOk = repeatEmitted.some((e) => e.action === 'block' && e.kind === 'repeat') && last.command.includes('shell-guard')
if (!repeatOk) failures++
console.log(`${repeatOk ? 'ok  ' : 'FAIL'} ${'repeat after 3'.padEnd(32)} block/repeat`)

const counts = {}
for (const e of events) counts[`${e.action}/${e.kind}`] = (counts[`${e.action}/${e.kind}`] ?? 0) + 1
console.log('\nEvents:')
for (const [key, count] of Object.entries(counts).sort()) console.log(`  ${key.padEnd(16)} ${count}`)
const calls = fixtures.length + 4
console.log(`\n${calls} hook calls in ${elapsed.toFixed(1)} ms (${(elapsed / calls).toFixed(2)} ms/call)`)

if (failures) {
  console.error(`\nbench: ${failures} mismatch(es)`)
  process.exit(1)
}
