# AGENTS.md

## What this repo ships

One OpenCode v2 plugin with no tools. It adds one short hint to the system
prompt through `ctx.session.hook("context")`, only when the request carries the
`shell` tool (an absent tool map stays fail-open; `skipAgents` skips named
agents; `hint: false` turns it off). It
hooks `ctx.shell.hook("create.before")` to do five things to each shell command: it moves a prefix `cd` into the tool
cwd, it rewrites `grep` to `rg` segment by segment, it refuses `sed -i`, it
refuses a plain shell read, and it stops a command the model repeats. Everything
else goes through `rtk`.

## Layout

| File | Role |
| --- | --- |
| `index.js` | `guardChain`, `toRipgrep`, `editsInPlace`, `readsFile`, `splitChain`, `extractCwd`, `repeated`, `rewrite`, the hook |
| `index.test.mjs` | The whole test suite, `node --test` |

## Hard rules

- A rewrite must never widen what the permission rules allow. `rtk hook opencode`
  answers `{}` for exactly that reason: an empty answer keeps the original command.
  Do not parse the `rtk` output yourself or rebuild the command.
- The loop breaker counts per directory, and only for commands that are identical
  in text. `REPEAT_LIMIT = 3` means the fourth identical command fails;
  `RESET_AFTER_MS` resets the count after a gap.
- The blocked command must exit non-zero and print the reason on stderr. The model
  reads stderr, so the message says what to do instead.
- `rtk` missing, slow to answer or printing garbage must all leave the command
  unchanged. `rewrite` catches everything on purpose.
- No dependency outside `node:` builtins.
- The system prompt hint goes only to requests whose `event.tools` includes
  `shell`. A missing tool map injects the hint (fail open); a present map
  without `shell` does not. `skipAgents` takes a string or an array of agent
  ids and skips those agents. Subagents with the shell tool still get the
  hint. Keep `HINT` under 200 characters, and keep the refusals. The hint
  prevents most of them; the refusal still catches the rest.
- The guard walks every segment of a chain, split on `&&`, `||`, `|` and `;`, and
  rewrites grep inside a simple `$(...)` substitution. A backtick, a nested
  `$(`, or unbalanced quotes leave the whole command untouched. Do not narrow it
  back to the first word: that reached 1 725 `grep` calls where the chain reaches
  19 976.
- A flag ripgrep reads differently must leave the whole segment unchanged.
  `toRipgrep` returns its input on any flag outside `GREP_SHORT` and outside the
  `--include`/`--exclude`/`--exclude-dir` mappings.
- `rg` respects `.gitignore` and `grep -r` does not. This is a documented behavior
  change, not a bug: it keeps the shell path consistent with the `grep` tool.
- A plain read (`cat`, `head`, `tail`, `sed -n` on a file) is blocked with a
  message that points at the `read` tool. A pipe, a redirection, a heredoc,
  `tail -f`, a chain, a loop and a multi-line script stay untouched. Inside
  `$(...)` a read bails the whole command, the same way `sed -i` does.

## Before you commit

```bash
npm test
node --check index.js
```

## Release

The `Release` workflow publishes when the `package.json` version is absent from
npm. Bump first, push second.

```bash
npm version patch --no-git-tag-version
git add -A && git commit -m "chore: release X.Y.Z"
git push origin main
```

## Commits

Imperative subject, 72 characters or fewer, no trailing period.
