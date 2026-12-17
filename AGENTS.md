# AGENTS.md

## What this repo ships

One OpenCode v2 plugin with no tools. It hooks `ctx.shell.hook("create.before")`
and does four things to each shell command: it moves a prefix `cd` into the tool
cwd, it rewrites `grep` to `rg` segment by segment, it refuses `sed -i`, and it
stops a command the model repeats. Everything else goes through `rtk`.

## Layout

| File | Role |
| --- | --- |
| `index.js` | `guardChain`, `toRipgrep`, `editsInPlace`, `splitChain`, `extractCwd`, `repeated`, `rewrite`, the hook |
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
