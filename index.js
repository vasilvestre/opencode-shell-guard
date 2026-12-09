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

import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const REPEAT_LIMIT = 3
const RESET_AFTER_MS = 120_000

const LOOP_MESSAGE =
  'shell-guard: same command ran 3 times in a row. Stop repeating it. ' +
  'Use one bounded wait loop (timeout 300 bash -c "until CHECK; do sleep 5; done"), ' +
  'change the command, or report the blocker to the user.'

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
    await ctx.shell.hook('create.before', (event) => {
      if (typeof event.command !== 'string' || event.command.length === 0) return

      const dir = event.cwd ?? ctx.location.directory
      const moved = extractCwd(event.command, dir)
      if (moved) {
        // A missing directory fails the spawn, as the `cd` would have failed.
        event.cwd = moved.cwd
        event.command = moved.command
      }

      const next = repeated(lastByDir.get(event.cwd ?? dir), event.command, Date.now())
      lastByDir.set(event.cwd ?? dir, next)

      if (next.count > REPEAT_LIMIT) {
        event.command = `printf '%s\\n' '${LOOP_MESSAGE}' >&2; exit 1`
        return
      }

      event.command = rewrite(event.command)
    })
  },
}
