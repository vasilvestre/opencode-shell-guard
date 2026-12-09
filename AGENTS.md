# AGENTS.md

## What this repo ships

One OpenCode v2 plugin with no tools. It hooks `ctx.shell.hook("create.before")`
and does two things to each shell command: it rewrites the command through `rtk`,
and it stops a command the model repeats.

## Layout

| File | Role |
| --- | --- |
| `index.js` | `rewrite(command)`, `repeated(previous, command, now)`, the hook |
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
