// shell-guard — OpenCode v2 plugin.
//
// Two jobs, both on the shell tool:
//
// 1. Rewrite the command through `rtk hook opencode`, the same rewrite Claude
//    gets from its PreToolUse hook. The AGENTS.md line "always use rtk" was
//    followed on 10% of commands; a hook is followed on all of them.
//    rtk answers `{}` when a rewrite would change what OpenCode's permission
//    rules decide, so a rewrite never widens what may run.
// 2. Stop a repeated command. One session ran the same grep 4,131 times.
//    The 4th identical command in a row is replaced by a failing message the
//    model reads, so the loop cannot continue.
// 3. Move `cd X && rest` into the tool's cwd. "70% of shell calls start with cd"
//    was written in two instruction files and obeyed on 23% of them; a hook is
//    obeyed on all. A prefix `cd` also hides the real command from rtk and from
//    the permission rules, which match on the first word.
// 4. Point `grep -r` at `rg` and stop `sed -i`. Measured over seventeen days of
//    OpenCode v2 sessions: 9 221 bare `grep` and 2 128 `sed -i` calls. A
//    sentence in AGENTS.md does not move those numbers, a rewrite does.
// 5. Refuse a lone shell read (`cat`, `head`, `tail`, `sed -n` on a file) and
//    point at the `read` tool. Measured over 48 days: 7 229 `sed -n` and
//    5 186 `cat` calls, still 1 665 and 1 321 in the four days after 1.2 shipped.

import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { makeLogger } from '@vasilvestre/opencode-plugin-kit'

// Opt-in JSONL logging: set `log` in the plugin options or the
// OPENCODE_PLUGIN_LOG environment variable to a file path, or `true`/`1` for
// ~/.local/share/opencode/plugin-metrics.jsonl. Only the action and kind are
// logged, never the command text.

const REPEAT_LIMIT = 3
const RESET_AFTER_MS = 120_000

const LOOP_MESSAGE =
  'shell-guard: same command ran 3 times in a row. Stop repeating it. ' +
  'Use one bounded wait loop (timeout 300 bash -c "until CHECK; do sleep 5; done"), ' +
  'change the command, or report the blocker to the user.'

const SED_MESSAGE =
  'shell-guard: sed -i rewrites a file with no diff and no undo. ' +
  'Use the edit tool with oldString and newString instead.'

const READ_MESSAGE =
  'shell-guard: refusing a shell read. Use the read tool with offset and limit instead: ' +
  'it returns line numbers and records the file as read.'

// One line in each request that carries the shell tool. A refused read or sed -i
// costs a whole extra request that resends the context; this line costs about
// 50 tokens per request, so it pays as soon as it prevents one refusal in a few
// hundred requests. The refusal stays as the safety net.
// Without the sentence on many files, muse-ember-1.1 renamed over 25 files with one
// edit per file, for almost three times the cost (bench/pearl, task rename).
// A shell grep is only discouraged: rewritten to rg it still answers, while a
// refusal would cost the extra request this line exists to avoid.
export const HINT =
  'Shell: use the read tool, not cat, head, tail or sed -n; the grep tool, not grep or rg; ' +
  'the edit tool for one file, perl -pi for the same change in many. ' +
  'The shell refuses plain reads and sed -i.'

// `skipAgents` takes one agent id or a list of them.
function skipAgentSet(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  return new Set(list.filter((name) => typeof name === 'string' && name))
}

// An absent tool map cannot be inspected, so the hint stays. A present map
// without `shell` means the request cannot run shell commands.
function hasShellTool(tools) {
  if (!tools || typeof tools !== 'object') return true
  return Boolean(tools.shell)
}

// A quoted string is printed with printf so the message cannot be shell-expanded.
function blocked(message) {
  return `printf '%s\\n' '${message}' >&2; exit 1`
}

const lastByDir = new Map()

export function rewrite(command) {
  if (command.startsWith('rtk ')) return command
  try {
    const out = execFileSync('rtk', ['hook', 'opencode', command], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const parsed = JSON.parse(out)
    return typeof parsed.command === 'string' && parsed.command.length > 0 ? parsed.command : command
  } catch {
    return command
  }
}

// Flags whose meaning is identical in ripgrep. Anything else returns the command
// unchanged: a wrong rewrite is worse than a slow grep.
// -h and -L mean something else in rg (help, follow), so they bail like an unknown flag.
// So does -I: rg drops the file names. -E is dropped below: rg reads extended regex
// by default. -P stays out: it needs an rg built with PCRE2.
const GREP_SHORT = new Set(['r', 'R', 'n', 'i', 'l', 'c', 'o', 'w', 's', 'q', 'v', 'F', 'E'])

// Read the flags rg accepts instead of keeping a second hand-written list: the
// first version shipped --include to rg and made the command fail.
let rgHelp = null
export function rgLongFlags() {
  if (rgHelp) return rgHelp
  try {
    const help = execFileSync('rg', ['--help'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] })
    rgHelp = new Set([...help.matchAll(/--([a-z0-9][a-z0-9-]*)/g)].map((m) => m[1]))
  } catch {
    rgHelp = new Set()
  }
  return rgHelp
}

// GNU grep accepts its file filters after the pattern, ripgrep only has -g.
function negated(glob) {
  return /^['"]/.test(glob) ? glob[0] + '!' + glob.slice(1) : `!${glob}`
}

// --exclude-dir names a directory, so the negation needs /** under it. The
// /** stays inside the quotes for a quoted directory.
function negatedDir(dir) {
  return /^['"]/.test(dir) ? negated(dir.slice(0, -1) + '/**' + dir.slice(-1)) : `!${dir}/**`
}

export function toRipgrep(command) {
  const m = /^grep((?:\s+-[^\s]+)*)([\s\S]*)$/.exec(command)
  if (!m) return command
  const flags = m[1] ? m[1].trim().split(/\s+/) : []
  const out = []
  for (const flag of flags) {
    // -r is what rg does by default, so dropping it keeps every search the same.
    if (flag === '--recursive') continue
    if (flag.startsWith('--include=')) {
      out.push(`-g ${flag.slice('--include='.length)}`)
      continue
    }
    if (flag.startsWith('--exclude=')) {
      // Keep the quoting: -g '!*.map' works everywhere, -g !'*.map' only in a non-interactive shell.
      out.push(`-g ${negated(flag.slice('--exclude='.length))}`)
      continue
    }
    if (flag.startsWith('--exclude-dir=')) {
      const dir = flag.slice('--exclude-dir='.length)
      if (!dir) return command
      out.push(`-g ${negatedDir(dir)}`)
      continue
    }
    if (flag.startsWith('--')) return command
    const letters = flag.slice(1)
    if (!letters || ![...letters].every((letter) => GREP_SHORT.has(letter))) return command
    // -r/-R are rg's default, and -E is rg's default regex flavour, so all three drop.
    const kept = [...letters].filter((letter) => letter !== 'r' && letter !== 'R' && letter !== 'E').join('')
    if (kept) out.push(`-${kept}`)
  }
  const own = splitChain(m[2])[0].text
  // Without -E, grep reads `a\|b` as a choice and `f(` as text; rg reads both the
  // other way round, and finds nothing without an error. rtk handles those.
  const short = flags.filter((flag) => !flag.startsWith('--')).join('')
  if (!/[EF]/.test(short) && /[+?(){}|]/.test(own)) return command
  // After the pattern, -r means --replace to rg and -E an encoding.
  if (/\s-[a-zA-Z]*[rREIhL]/.test(own)) return command
  const rest = m[2]
    .replace(/(^|\s)--include=(\S+)/g, ' -g $2')
    .replace(/(^|\s)--exclude=(\S+)/g, (_, space, glob) => ` -g ${negated(glob)}`)
    .replace(/(^|\s)--include\s+(\S+)/g, ' -g $2')
    .replace(/(^|\s)--exclude-dir=(\S+)/g, (_, space, dir) => ` -g ${negatedDir(dir)}`)
    .replace(/(^|\s)--exclude-dir\s+(\S+)/g, (_, space, dir) => ` -g ${negatedDir(dir)}`)
  // Rust regex has no backreferences, so \1..\9 stays on grep.
  if (/\\[1-9]/.test(rest)) return command
  if (rgLongFlags().size === 0) return command
  const result = ['rg', ...out].join(' ') + rest
  // One long flag rg does not know and the whole command fails. Leave it to grep.
  for (const [, name] of result.matchAll(/--([a-z0-9][a-z0-9-]*)/g)) {
    if (!rgLongFlags().has(name)) return command
  }
  return result
}

export function editsInPlace(command) {
  const m = /^sed((?:\s+-\S+)*)([\s\S]*)$/.exec(command)
  if (!m) return false
  return m[1]
    .split(/\s+/)
    .filter(Boolean)
    .some((flag) => flag === '--in-place' || flag.startsWith('--in-place=') || /^-[a-zA-Z]*i/.test(flag))
}

const SHELL_READERS = new Set(['cat', 'head', 'tail', 'sed'])

// A plain file read through the shell: `cat f`, `head -n 5 f`, `tail f`,
// `sed -n '1,5p' f`. A pipe, a redirection, a heredoc or a multi-line script
// does something else with the output, so those stay untouched.
export function readsFile(command) {
  if (/[<>|]/.test(command) || command.includes('\n')) return false
  const [prog, ...tokens] = command.trim().split(/\s+/)
  if (!SHELL_READERS.has(prog)) return false
  const flags = tokens.filter((token) => token.startsWith('-'))
  const operands = tokens.filter((token) => !token.startsWith('-'))
  // `tail -f` follows a live file, it does not read it once.
  if (prog === 'tail' && flags.some((flag) => /^-[a-zA-Z]*[fF]/.test(flag) || flag.startsWith('--follow'))) return false
  if (prog === 'sed') {
    const prints = flags.some((flag) => /^-[a-zA-Z]*n/.test(flag) || flag.startsWith('--quiet') || flag.startsWith('--silent'))
    // The first operand is the sed script; the file comes after it.
    if (!prints || operands.length < 2) return false
  } else if (operands.length < 1) return false
  if (operands.some((token) => /^\/(dev|proc)\//.test(token))) return false
  return true
}

// The hook sees one command string, but most calls chain several: `cd x && grep -r`
// then `; sed -i`. Splitting on the operators lets each segment be rewritten on its
// own; without it the guard only ever reached the command at position zero.
export function splitChain(command) {
  const parts = []
  let buf = ''
  let quote = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote) {
      buf += ch
      if (ch === quote && command[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      buf += ch
      continue
    }
    const two = command.slice(i, i + 2)
    if (two === '&&' || two === '||') {
      parts.push({ text: buf, sep: ` ${two} ` })
      buf = ''
      i += 1
      continue
    }
    if (ch === '|' || ch === ';') {
      // `a; b` has no space before the semicolon, `a | b` does.
      parts.push({ text: buf, sep: ch === ';' ? '; ' : ' | ' })
      buf = ''
      continue
    }
    buf += ch
  }
  parts.push({ text: buf, sep: '' })
  return parts
}

function guardSegments(command, onEvent) {
  const parts = splitChain(command)
  // Only a read that is the whole command is refused. In a chain or a loop the
  // refusal also loses the other commands, and the model then opens every file
  // one by one: 53 of 58 refusals in bench/pearl were of that kind.
  const alone = parts.filter((part) => part.text.trim()).length === 1
  let changed = false
  const out = parts.map((part) => {
    const text = part.text.trim()
    if (!text) return part
    if (editsInPlace(text)) {
      changed = true
      onEvent?.({ action: 'block', kind: 'sed' })
      // Braced, so `a && { ...; exit 1; } && b` still stops b.
      return { text: `{ ${blocked(SED_MESSAGE)}; }`, sep: part.sep }
    }
    if (alone && readsFile(text)) {
      changed = true
      onEvent?.({ action: 'block', kind: 'read' })
      return { text: `{ ${blocked(READ_MESSAGE)}; }`, sep: part.sep }
    }
    const rg = toRipgrep(text)
    if (rg === text) return part
    changed = true
    onEvent?.({ action: 'rewrite', kind: 'grep' })
    return { text: rg, sep: part.sep }
  })
  return changed ? out.map((part) => part.text.trim() + part.sep).join('') : command
}

const MAX_PAREN_DEPTH = 10

// Find every `$( ... )` span. The walk is quote-aware: a `$(` inside single
// quotes is literal text, and parentheses inside quotes do not change the
// depth. Returns null when the command must stay untouched: a nested `$(`,
// unbalanced quotes or parentheses, or nesting past MAX_PAREN_DEPTH. A wrong
// rewrite inside a substitution is worse than a slow grep, so any doubt bails.
function findSubstitutions(command) {
  const spans = []
  let quote = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (ch === '\\') {
      i += 1
      continue
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null
        continue
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '$' && command[i + 1] === '(') {
      const end = substitutionEnd(command, i)
      if (end < 0) return null
      spans.push({ start: i, end })
      i = end
    }
  }
  return spans
}

function substitutionEnd(command, start) {
  let depth = 1
  let quote = null
  for (let j = start + 2; j < command.length; j++) {
    const ch = command[j]
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (ch === '\\') {
      j += 1
      continue
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null
        continue
      }
      if (ch === '$' && command[j + 1] === '(') return -1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '$' && command[j + 1] === '(') return -1
    if (ch === '(') {
      depth += 1
      if (depth > MAX_PAREN_DEPTH) return -1
      continue
    }
    if (ch === ')') {
      depth -= 1
      if (depth === 0) return j
    }
  }
  return -1
}

// Rewrite the grep segments inside one substitution body. A `sed -i` or read
// segment bails the whole command (returns null): blocking inside `$(...)`
// would capture the message instead of failing the command.
function rewriteSubstitution(inner, events) {
  const parts = splitChain(inner)
  const piped = parts.some((part) => part.sep === ' | ')
  let changed = false
  const out = []
  for (const part of parts) {
    const text = part.text.trim()
    if (!text) {
      out.push(part)
      continue
    }
    if (editsInPlace(text) || (!piped && readsFile(text))) return null
    const rg = toRipgrep(text)
    if (rg === text) {
      out.push(part)
      continue
    }
    changed = true
    events.push({ action: 'rewrite', kind: 'grep' })
    out.push({ text: rg, sep: part.sep })
  }
  return changed ? out.map((part) => part.text.trim() + part.sep).join('') : inner
}

export function guardChain(command, onEvent) {
  // A backtick substitution pairs quotes differently, so those stay untouched.
  if (command.includes('`')) return command
  const spans = findSubstitutions(command)
  if (spans === null) return command
  if (spans.length === 0) return guardSegments(command, onEvent)
  if (command.includes('__shell_guard_sub_')) return command
  const token = (k) => `__shell_guard_sub_${k}__`
  const events = []
  const inners = []
  let masked = ''
  let cursor = 0
  for (let k = 0; k < spans.length; k++) {
    const { start, end } = spans[k]
    const rewritten = rewriteSubstitution(command.slice(start + 2, end), events)
    if (rewritten === null) return command
    inners.push(rewritten)
    masked += command.slice(cursor, start) + token(k)
    cursor = end + 1
  }
  masked += command.slice(cursor)
  const guarded = guardSegments(masked, onEvent)
  // A blocked outside segment drops its token, so the substitution no longer
  // runs. Return the block as-is and keep the inner events unreported.
  if (inners.some((_, k) => !guarded.includes(token(k)))) return guarded
  for (const event of events) onEvent?.(event)
  let result = guarded
  for (let k = 0; k < inners.length; k++) {
    result = result.replace(token(k), () => `$(${inners[k]})`)
  }
  return result
}

export function extractCwd(command, dir) {
  const m = /^cd\s+(['"]?)([^\s'";&|]+)\1\s*&&\s*([\s\S]+)$/.exec(command)
  if (!m) return null
  const target = m[2]
  // $, a backtick, a glob or ~ would change meaning once moved out of the shell.
  if (target === '-' || /[$`*?~]/.test(target)) return null
  return { cwd: resolve(dir, target), command: m[3] }
}

export function repeated(previous, command, now) {
  if (!previous) return { command, count: 1, at: now }
  if (previous.command !== command || now - previous.at > RESET_AFTER_MS) {
    return { command, count: 1, at: now }
  }
  return { command, count: previous.count + 1, at: now }
}

export default {
  id: 'vasilvestre.opencode-shell-guard',
  async setup(ctx) {
    const log = makeLogger('opencode-shell-guard', ctx?.options)
    const emit = (fields) => log('shell', fields)
    const skipAgents = skipAgentSet(ctx?.options?.skipAgents)

    // Subagents get the hint too, as long as the request carries the shell tool.
    if (ctx?.options?.hint !== false && typeof ctx?.session?.hook === 'function') {
      await ctx.session.hook('context', (event) => {
        if (event?.agent && skipAgents.has(event.agent)) return
        if (!hasShellTool(event?.tools)) return
        if (Array.isArray(event?.system)) event.system.push({ type: 'text', text: HINT })
      })
    }

    await ctx.shell.hook('create.before', (event) => {
      if (typeof event.command !== 'string' || event.command.length === 0) return

      const dir = event.cwd ?? ctx.location.directory
      const moved = extractCwd(event.command, dir)
      if (moved) {
        // A missing directory fails the spawn, as the `cd` would have failed.
        event.cwd = moved.cwd
        event.command = moved.command
        emit({ action: 'rewrite', kind: 'cd' })
      }

      const next = repeated(lastByDir.get(event.cwd ?? dir), event.command, Date.now())
      lastByDir.set(event.cwd ?? dir, next)

      if (next.count > REPEAT_LIMIT) {
        event.command = blocked(LOOP_MESSAGE)
        emit({ action: 'block', kind: 'repeat' })
        return
      }

      const guarded = guardChain(event.command, emit)
      // rtk only rewrites a command whose first word it knows, so a guard hit
      // already decided the shape; running both would rewrite twice.
      if (guarded === event.command) {
        const rewritten = rewrite(event.command)
        if (rewritten !== event.command) emit({ action: 'rewrite', kind: 'rtk' })
        event.command = rewritten
      } else {
        event.command = guarded
      }
    })
  },
}
