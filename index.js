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

import { execFileSync } from 'node:child_process'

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
      const next = repeated(lastByDir.get(dir), event.command, Date.now())
      lastByDir.set(dir, next)

      if (next.count > REPEAT_LIMIT) {
        event.command = `printf '%s\\n' '${LOOP_MESSAGE}' >&2; exit 1`
        return
      }

      event.command = rewrite(event.command)
    })
  },
}
