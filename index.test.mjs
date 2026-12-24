import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import plugin, { HINT, editsInPlace, extractCwd, guardChain, readsFile, repeated, rewrite, rgLongFlags, splitChain, toRipgrep } from './index.js'

// Drive the hook the way OpenCode does, with a fake ctx.
async function harness(options = {}) {
  let hook
  const ctx = {
    options,
    location: { directory: options.dir ?? '/tmp' },
    shell: {
      hook: async (name, cb) => {
        if (name === 'create.before') hook = cb
        return { dispose: async () => {} }
      },
    },
  }
  await plugin.setup(ctx)
  assert.equal(typeof hook, 'function', 'create.before must be registered')
  return (event) => hook(event)
}

// Without rg the rewrite bails on purpose, so these tests only assert where it runs.
const hasRg = rgLongFlags().size > 0

test('counts identical commands', () => {
  let s
  for (let i = 1; i <= 4; i++) s = repeated(s, 'git status', 1000)
  assert.equal(s.count, 4)
})

test('different command resets the count', () => {
  let s = repeated(undefined, 'git status', 1000)
  s = repeated(s, 'git status', 2000)
  s = repeated(s, 'git diff', 3000)
  assert.equal(s.count, 1)
})

test('a long gap resets the count', () => {
  let s = repeated(undefined, 'cargo test', 0)
  s = repeated(s, 'cargo test', 200_000)
  assert.equal(s.count, 1)
})

test('leaves rtk commands alone', () => {
  assert.equal(rewrite('rtk git status'), 'rtk git status')
})

test('unknown and missing commands pass through', () => {
  assert.equal(rewrite('some-command-that-does-not-exist --x'), 'some-command-that-does-not-exist --x')
})

test('a leading cd becomes the cwd', () => {
  assert.deepEqual(extractCwd('cd /tmp && ls -la', '/repo'), { cwd: '/tmp', command: 'ls -la' })
  assert.deepEqual(extractCwd('cd sub&&git status', '/repo'), { cwd: '/repo/sub', command: 'git status' })
})

test('a cd that a shell must evaluate stays', () => {
  assert.equal(extractCwd('cd "$HOME/x" && ls', '/repo'), null)
  assert.equal(extractCwd('cd ~/x && ls', '/repo'), null)
  assert.equal(extractCwd('cd - && ls', '/repo'), null)
  assert.equal(extractCwd('cd * && ls', '/repo'), null)
  assert.equal(extractCwd('cd "my dir" && ls', '/repo'), null)
  assert.equal(extractCwd('ls && cd /tmp', '/repo'), null)
  assert.equal(extractCwd('cd /tmp; ls', '/repo'), null)
})

test('grep becomes rg and drops -r', { skip: !hasRg }, () => {
  assert.equal(toRipgrep('grep -rn foo src'), 'rg -n foo src')
  assert.equal(toRipgrep('grep -r foo .'), 'rg foo .')
  assert.equal(toRipgrep('grep --recursive -i foo .'), 'rg -i foo .')
})

test('grep -E maps to rg, -F is kept, -P and backreferences stay on grep', { skip: !hasRg }, () => {
  assert.equal(toRipgrep('grep -E foo f'), 'rg foo f')
  assert.equal(toRipgrep('grep -rnE foo f'), 'rg -n foo f')
  assert.equal(toRipgrep("grep -En '(a)\\1' f"), "grep -En '(a)\\1' f")
  assert.equal(toRipgrep("grep -F 'a.b' f"), "rg -F 'a.b' f")
  assert.equal(toRipgrep("grep -P '\\d' f"), "grep -P '\\d' f")
})

test('grep keeps its pipe and its quoting', { skip: !hasRg }, () => {
  assert.equal(toRipgrep("grep -rn 'a b' src | head -5"), "rg -n 'a b' src | head -5")
  assert.equal(toRipgrep('grep -c ERROR log.txt'), 'rg -c ERROR log.txt')
})

test('grep flags rg does not share are left alone', () => {
  assert.equal(toRipgrep('grep -P "a(?=b)" f'), 'grep -P "a(?=b)" f')
  assert.equal(toRipgrep('grep -e foo f'), 'grep -e foo f')
  assert.equal(toRipgrep('grep --perl-regexp foo f'), 'grep --perl-regexp foo f')
  assert.equal(toRipgrep('ag foo'), 'ag foo')
})

test('--include becomes -g, --exclude becomes -g !', { skip: !hasRg }, () => {
  assert.equal(toRipgrep("grep -rn --include='*.ts' foo src"), "rg -n -g '*.ts' foo src")
  assert.equal(toRipgrep("grep -rn --exclude='*.map' foo src"), "rg -n -g '!*.map' foo src")
})

test('--exclude-dir becomes -g !dir/**', { skip: !hasRg }, () => {
  assert.equal(toRipgrep('grep -rn foo --exclude-dir=node_modules .'), 'rg -n foo -g !node_modules/** .')
  assert.equal(toRipgrep('grep -rn foo --exclude-dir node_modules .'), 'rg -n foo -g !node_modules/** .')
  assert.equal(toRipgrep("grep -rn foo --exclude-dir='node_modules' ."), "rg -n foo -g '!node_modules/**' .")
  assert.equal(toRipgrep("grep -rn foo --exclude-dir 'node_modules' ."), "rg -n foo -g '!node_modules/**' .")
  assert.equal(toRipgrep('grep -rn --exclude-dir=node_modules foo .'), 'rg -n -g !node_modules/** foo .')
})

test('sed -i is caught, sed reading is not', () => {
  assert.equal(editsInPlace('sed -i s/a/b/ x'), true)
  assert.equal(editsInPlace('sed -i.bak -e s/a/b/ x'), true)
  assert.equal(editsInPlace('sed -n -i s/a/b/ x'), true)
  assert.equal(editsInPlace('sed -ni s/a/b/ x'), true)
  assert.equal(editsInPlace('sed -n 1,5p x'), false)
  assert.equal(editsInPlace('sed --in-place s/a/b/ x'), true)
})

test('a plain shell read is caught, a pipe or a redirect is not', () => {
  assert.equal(readsFile('cat file.txt'), true)
  assert.equal(readsFile('cat -n file.txt'), true)
  assert.equal(readsFile('head -n 20 file.txt'), true)
  assert.equal(readsFile('tail -n 20 file.txt'), true)
  assert.equal(readsFile("sed -n '1,50p' file.txt"), true)
  assert.equal(readsFile('sed -n 1,50p file.txt'), true)
  assert.equal(readsFile('tail -f log.txt'), false)
  assert.equal(readsFile("sed -n 's/a/b/p'"), false)
  assert.equal(readsFile('cat file.txt | jq .'), false)
  assert.equal(readsFile('cat file.txt > copy.txt'), false)
  assert.equal(readsFile("cat <<'EOF' > file.txt"), false)
  assert.equal(readsFile('cat /dev/null'), false)
  assert.equal(readsFile('ls -la'), false)
  assert.equal(readsFile('echo $(cat file.txt)'), false)
})

test('a shell read is blocked and points at the read tool', () => {
  const out = guardChain('cat file.txt')
  assert.match(out, /^\{ printf '.*read tool.*; exit 1; \}$/)
  assert.equal(guardChain('cat file.txt | jq .'), 'cat file.txt | jq .')
})

test('a read in a chain or a loop runs, so the other commands are not lost', () => {
  for (const command of [
    'git status && cat file.txt',
    'head -n 20 a.log; wc -l b.log',
    'cat a.txt; cat b.txt',
    'for f in src/*.js; do cat "$f"; done',
  ]) assert.equal(guardChain(command), command)
  assert.match(guardChain('cat a.txt; sed -i s/a/b/ a.txt'), /^cat a\.txt; \{ printf '.*edit tool/)
  assert.match(guardChain('cat a.txt;'), /read tool/)
})

test('a shell read inside a substitution keeps the command untouched', () => {
  assert.equal(guardChain('echo $(cat file.txt)'), 'echo $(cat file.txt)')
  assert.equal(guardChain('echo $(cat file.txt | jq .)'), 'echo $(cat file.txt | jq .)')
})

test('a chain keeps its operators and its quoted separators', () => {
  assert.deepEqual(splitChain("a && b | c; d || e"), [
    { text: 'a ', sep: ' && ' },
    { text: ' b ', sep: ' | ' },
    { text: ' c', sep: '; ' },
    { text: ' d ', sep: ' || ' },
    { text: ' e', sep: '' },
  ])
  assert.deepEqual(splitChain("grep -rn 'a && b' f"), [{ text: "grep -rn 'a && b' f", sep: '' }])
})

test('every segment of a chain gets rewritten, not only the first', { skip: !hasRg }, () => {
  assert.equal(guardChain('git status && grep -rn foo src'), 'git status && rg -n foo src')
  assert.equal(guardChain('grep -c a f; grep -c b f'), 'rg -c a f; rg -c b f')
  assert.equal(guardChain('rg -n foo src'), 'rg -n foo src')
})

test('sed -i is blocked even in the middle of a chain', () => {
  const out = guardChain('make && sed -i s/a/b/ x && make')
  assert.match(out, /^make && \{ printf .*edit tool.*; \} && make$/)
  assert.match(out, /exit 1/)
})

test('grep inside a command substitution becomes rg', { skip: !hasRg }, () => {
  assert.equal(guardChain('x=$(grep -c foo f); echo $x'), 'x=$(rg -c foo f); echo $x')
  assert.equal(guardChain('echo $(grep -rn x src)'), 'echo $(rg -n x src)')
  assert.equal(guardChain('$(grep a; grep b)'), '$(rg a; rg b)')
  assert.equal(guardChain('echo $(grep -rn x src) | grep -c foo'), 'echo $(rg -n x src) | rg -c foo')
})

test('each rewritten grep inside a substitution logs a rewrite event', { skip: !hasRg }, () => {
  const events = []
  guardChain('$(grep a; grep b)', (event) => events.push(event))
  assert.deepEqual(events, [
    { action: 'rewrite', kind: 'grep' },
    { action: 'rewrite', kind: 'grep' },
  ])
})

test('a backtick substitution keeps the command untouched', () => {
  assert.equal(guardChain('echo `grep x`'), 'echo `grep x`')
  assert.equal(guardChain('echo `grep -rn x src` | grep -c y'), 'echo `grep -rn x src` | grep -c y')
})

test('sed -i inside a substitution keeps the command untouched', () => {
  assert.equal(guardChain('echo $(sed -i s/a/b/ x)'), 'echo $(sed -i s/a/b/ x)')
  assert.equal(guardChain('echo $(grep -c a f; sed -i s/a/b/ x)'), 'echo $(grep -c a f; sed -i s/a/b/ x)')
})

test('a nested or unbalanced substitution keeps the command untouched', () => {
  assert.equal(guardChain('echo $(echo $(grep -c x f))'), 'echo $(echo $(grep -c x f))')
  assert.equal(guardChain('echo $(grep -c x f'), 'echo $(grep -c x f')
})

test('a file filter after the pattern is moved too', { skip: !hasRg }, () => {
  assert.equal(toRipgrep('grep -rn foo --include="*.ts" src'), 'rg -n foo -g "*.ts" src')
  assert.equal(toRipgrep('grep -rn foo --include "*.ts" src'), 'rg -n foo -g "*.ts" src')
  assert.equal(toRipgrep('grep -rn foo src --exclude="*.map"'), 'rg -n foo src -g "!*.map"')
})

test('a flag rg reads differently keeps the command on grep', () => {
  assert.equal(toRipgrep('grep -h foo f'), 'grep -h foo f')
  assert.equal(toRipgrep('grep -L foo f'), 'grep -L foo f')
  assert.equal(toRipgrep('grep --binary-files=text foo f'), 'grep --binary-files=text foo f')
  assert.equal(toRipgrep('grep -rn foo --exclude-dir'), 'grep -rn foo --exclude-dir')
})

test('every long flag in a rewrite is one rg accepts', { skip: !hasRg }, () => {
  const cases = ['grep -rn foo --include="*.ts" src', 'grep -c a f', 'grep -rn --exclude="*.map" foo .']
  for (const command of cases) {
    const out = toRipgrep(command)
    if (!out.startsWith('rg ')) continue
    for (const [, name] of out.matchAll(/--([a-z0-9][a-z0-9-]*)/g)) {
      assert.ok(rgLongFlags().has(name), `rg rejects --${name} in ${out}`)
    }
  }
})

test('logs a cd rewrite and a sed block without command text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shell-guard-'))
  const file = join(dir, 'metrics.jsonl')
  try {
    const run = await harness({ log: file })
    const event = { command: 'cd /tmp && sed -i s/a/b/ secret.txt', cwd: dir }
    await run(event)
    const raw = readFileSync(file, 'utf8')
    const lines = raw.trim().split('\n').map((line) => JSON.parse(line))
    assert.deepEqual(
      lines.map((line) => [line.event, line.action, line.kind]),
      [
        ['shell', 'rewrite', 'cd'],
        ['shell', 'block', 'sed'],
      ],
    )
    for (const line of lines) {
      assert.equal(line.plugin, 'opencode-shell-guard')
      assert.equal(typeof line.ts, 'string')
    }
    assert.ok(!raw.includes('secret.txt'), 'the command text must never be logged')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('logs a repeat block', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shell-guard-'))
  const file = join(dir, 'metrics.jsonl')
  try {
    const run = await harness({ log: file })
    const cwd = join(dir, 'repeat-cwd')
    for (let i = 0; i < 4; i++) await run({ command: 'sed -i s/a/b/ x', cwd })
    const lines = readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const repeats = lines.filter((line) => line.kind === 'repeat')
    assert.equal(repeats.length, 1)
    assert.equal(repeats[0].action, 'block')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// The hint goes into a request's system prompt that carries the shell tool,
// unless `hint: false` or the agent is in `skipAgents`.
async function contextHook(options) {
  let context
  const ctx = {
    options,
    location: { directory: '/tmp' },
    shell: { hook: async () => ({ dispose: async () => {} }) },
    session: {
      hook: async (name, cb) => {
        if (name === 'context') context = cb
        return { dispose: async () => {} }
      },
    },
  }
  await plugin.setup(ctx)
  return context
}

async function systemAfter(options, event) {
  const context = await contextHook(options)
  assert.equal(typeof context, 'function', 'context must be registered')
  await context(event)
  return event.system
}

test('adds the shell hint when the request has the shell tool', async () => {
  const base = { type: 'text', text: 'base' }
  const system = await systemAfter({}, { system: [base], tools: { shell: {}, read: {} } })
  assert.deepEqual(system.at(-1), { type: 'text', text: HINT })
  assert.match(HINT, /read tool/)
  assert.match(HINT, /edit tool/)
  assert.match(HINT, /grep tool/)
  assert.ok(HINT.length < 200, 'the hint stays short: it is sent with each shell request')
})

test('leaves the system prompt alone when the shell tool is absent', async () => {
  const base = { type: 'text', text: 'base' }
  const system = await systemAfter({}, { system: [base], tools: { read: {}, grep: {} } })
  assert.deepEqual(system, [base])
})

test('adds the shell hint when the tool map is absent', async () => {
  const base = { type: 'text', text: 'base' }
  const system = await systemAfter({}, { system: [base] })
  assert.deepEqual(system.at(-1), { type: 'text', text: HINT })
})

test('a subagent with the shell tool gets the hint', async () => {
  const base = { type: 'text', text: 'base' }
  const event = { system: [base], agent: 'worker', parentID: 'ses_parent', tools: { shell: {} } }
  const system = await systemAfter({}, event)
  assert.deepEqual(system.at(-1), { type: 'text', text: HINT })
})

test('skipAgents skips the named agents only', async () => {
  const base = { type: 'text', text: 'base' }
  const options = { skipAgents: ['reviewer', 'plan'] }
  const skipped = await systemAfter(options, { system: [base], agent: 'reviewer', tools: { shell: {} } })
  assert.deepEqual(skipped, [base])
  const kept = await systemAfter(options, { system: [base], agent: 'build', tools: { shell: {} } })
  assert.deepEqual(kept.at(-1), { type: 'text', text: HINT })
  const single = await systemAfter({ skipAgents: 'reviewer' }, { system: [base], agent: 'reviewer', tools: { shell: {} } })
  assert.deepEqual(single, [base])
})

test('hint: false leaves the system prompt alone', async () => {
  assert.equal(await contextHook({ hint: false }), undefined)
})

test('a context without session hooks still registers the shell hook', async () => {
  const run = await harness({})
  assert.equal(typeof run, 'function')
})

test('a grep that rg would read differently stays on grep', { skip: !hasRg }, () => {
  // rg finds nothing for the first four and reports no error for three of them.
  for (const command of [
    'grep -rn "limits\\|timeout" lib',
    'grep -n "call(" lib/a.js',
    'grep -rn "x+y" lib',
    'grep -rn "\\(limits\\)" lib',
    'grep limits lib -rn', // rg reads -r as --replace
    'grep "limits|timeout" lib -rnE', // rg reads -E as an encoding
    'grep -rIn limits lib', // rg reads -I as --no-filename
  ]) assert.equal(toRipgrep(command), command)
  assert.equal(toRipgrep('grep -rnE "limits|timeout" lib'), 'rg -n "limits|timeout" lib')
  assert.equal(toRipgrep('grep -rnF "call(" lib'), 'rg -nF "call(" lib')
  assert.equal(toRipgrep('grep -rn limits lib | grep "a\\|b"'), 'rg -n limits lib | grep "a\\|b"')
})
