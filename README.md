# opencode-shell-guard

Fixes the shell commands an agent keeps getting wrong, and stops repeated commands,
in OpenCode v2. One hook, `ctx.shell.hook("create.before")`, five jobs.

This project is not built by the OpenCode team and is not affiliated with it in any way.

Only OpenCode v2 is supported. OpenCode v1 is not.

Each job exists because a sentence in `AGENTS.md` was measured and ignored. Where a
measurement is quoted below, it comes from 24 720 shell calls in seventeen days of
OpenCode v2 sessions.

## What it does

### 1. `grep` becomes `rg`

Every `grep` segment of a command becomes `rg`, with `-r` dropped because ripgrep
recurses by default and `--include` turned into `-g`, wherever the filter sits: GNU
grep accepts `--include` after the pattern, ripgrep does not.

Before a command is rewritten, its long flags are checked against `rg --help`. One
flag ripgrep does not know and the whole command fails, so an unknown flag leaves
the `grep` alone. `-h`, `-L` and `-I` also stay on `grep`: in ripgrep they mean help,
follow and no file name.

Without `-E`, `grep` reads `a\|b` as a choice and `f(` as text. ripgrep reads both the other
way round and finds nothing, often without an error. A pattern with `+ ? ( ) { } |` therefore
stays on `grep`, unless the command has `-E` or `-F`.

The hook reads the whole command, not only its first word: `cd x && grep -r` and
`make; grep -n` are both rewritten, segment by segment.

On 53 675 shell calls from one month of sessions, 12 637 commands get at least one such
rewrite. 6 360 more had one before 1.4.3 and now keep a `grep`, 5 895 of them with a `\|`.

Two differences you must know before you install it:

- `rg` respects `.gitignore`, `grep -r` does not. A search for something inside
  `node_modules` or `vendor` returns nothing where `grep` found it. This is the same
  default the `grep` tool uses, so the results stay consistent with the tool path.
- `rg` prints a column number and sorts its output.

### 2. `sed -i` is refused

`sed -i` rewrites a file with no diff and no undo, and the `edit` tool exists. The
command is replaced by a message the model reads:

```text
shell-guard: sed -i rewrites a file with no diff and no undo. Use the edit tool with
oldString and newString instead.
```

The replacement runs as `{ ...; exit 1; }`, so a chain like `a && sed -i ... && b`
still stops at `b`.

Measured: 198 in-place calls in seventeen days, 160 of which the hook reaches. The
other 38 sit inside `$(...)` or a backtick, which the hook leaves alone.

### 3. `cd x && rest` moves into the tool's cwd

The tool call carries a `cwd` field, so the `cd` becomes a field instead of a command
prefix. A prefix `cd` also hides the real command from rtk and from the permission
rules, which match on the first word.

Measured: "always run commands from the right directory" appeared in two instruction
files and was obeyed on 23% of commands.

### 4. Repeated commands stop

The 4th identical command in a row, in the same directory, within 120 seconds, is
replaced by a failing message. A different command or a two-minute gap resets the
count.

```text
shell-guard: same command ran 3 times in a row. Stop repeating it. Use one bounded
wait loop (timeout 300 bash -c "until CHECK; do sleep 5; done"), change the command,
or report the blocker to the user.
```

Measured: one session ran the same `grep` 4 131 times.

### 5. A shell read is refused

`cat file`, `head -n 20 file`, `tail file` and `sed -n '1,50p' file` print a file
with no line numbers and leave it unread for the edit tool. The command is
replaced by a message that points at the `read` tool with offset and limit:

```text
shell-guard: refusing a shell read. Use the read tool with offset and limit instead: it returns line numbers and records the file as read.
```

Only a read that is the whole command is refused, with or without a leading `cd`. In a chain or a
loop, a refusal would also lose the other commands, so `head a.log; wc -l *.log` and
`for f in src/*.js; do cat "$f"; done` run. A pipe, a redirection, a heredoc, `tail -f` and a
multi-line script stay untouched too.

Measured: 7 229 `sed -n` and 5 186 `cat` calls in 48 days, and still 1 665 and
1 321 in the four days ending 18 December 2026, after 1.2 shipped.

### 6. Everything else goes through `rtk`

Each remaining command goes through `rtk hook opencode "<cmd>"`. rtk answers `{}` when
a rewrite would change what the permission rules decide, so a rewrite never widens what
may run. Heredocs and multi-line scripts pass through unchanged. A command the guard
already rewrote skips rtk, so nothing is rewritten twice.

## Hint in the system prompt

Every refused `cat` or `sed -i` costs the model a whole extra request, which resends the context. To avoid most of them, the plugin adds one line to the system prompt, about 50 tokens:

> Shell: use the read tool, not cat, head, tail or sed -n; the grep tool, not grep or rg; the edit tool for one file, perl -pi for the same change in many. The shell refuses plain reads and sed -i.

A shell `grep` is discouraged, not refused. Rewritten to `rg` it still gives an answer, and a refusal would cost one more request.

The line is added only when the request carries the `shell` tool. A subagent with the shell tool gets the line too. When the request has no tool map, the plugin adds the line because it cannot tell. When the tool map exists and lacks `shell`, the plugin adds nothing.

The refusals stay as the safety net. Set `skipAgents` to one agent id or a list of them to skip those agents:

```jsonc
{
  "plugins": [["@vasilvestre/opencode-shell-guard", { "skipAgents": ["reviewer", "plan"] }]]
}
```

Set `hint` to `false` to drop the line for every request, for example to measure its effect:

```jsonc
{
  "plugins": [["@vasilvestre/opencode-shell-guard", { "hint": false }]]
}
```

## Logging

Logging is off by default. Set `log` to a file path and the plugin appends one JSON line per rewrite or block. Set it to `true` or `"1"` to use `~/.local/share/opencode/plugin-metrics.jsonl`. The `OPENCODE_PLUGIN_LOG` environment variable does the same when the option is absent.

```jsonc
{
  "plugins": [["@vasilvestre/opencode-shell-guard", { "log": true }]]
}
```

Each line has this shape:

```json
{"ts":"2026-01-01T00:00:00.000Z","plugin":"opencode-shell-guard","event":"shell","action":"rewrite","kind":"cd"}
```

- `action` is `rewrite` or `block`.
- `kind` is `cd`, `grep`, `sed`, `repeat`, `read` or `rtk`.

The plugin logs the action and the kind, never the command text. A logging error never breaks the hook.

## What it does not do

- It does not turn a shell command into a tool call. A hook receives a string and
  returns a string, so it can point `grep` at `rg`, never at the `grep` tool.
- It rewrites `grep` inside a simple `$(...)` substitution. A backtick, a nested `$(`, or unbalanced quotes leave the whole command untouched.
- It does not block `ls` or `find`: `ls -la` shows permissions and sizes that
  `glob` does not. It blocks a file read that is the whole command (`cat`, `head`,
  `tail`, `sed -n`), and leaves a chained, piped, redirected or followed read alone.

Atuin and similar history tools record the command before the hook runs. A `grep`
command still appears as `grep` in your history. Atuin cannot confirm a rewrite,
because it stores the command you requested, not the command that ran. To see
whether the hook fired, look at the plugin log. Enable logging with `log` or
`OPENCODE_PLUGIN_LOG`. The default file is
`~/.local/share/opencode/plugin-metrics.jsonl`.

## Install

From npm:

```bash
opencode plugin add @vasilvestre/opencode-shell-guard
```

```jsonc
{
  "plugins": ["@vasilvestre/opencode-shell-guard"]
}
```

Or from a clone of the plugin:

```jsonc
{
  "plugins": ["./plugins/opencode-shell-guard"]
}
```

Needs `rg` and `rtk` on `PATH`. Without `rg`, a rewritten command fails loudly. Without
`rtk`, the last rewrite silently does nothing and everything else still works.

Requires OpenCode 2. The plugin has no dependency outside `node:` builtins.
