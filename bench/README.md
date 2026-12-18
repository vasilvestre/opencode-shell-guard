# Benchmarks

Two benches live in this directory.

## Hook bench (no model)

`node bench/run.mjs` from the plugin root drives the real `create.before` hook on
the commands in `fixtures.jsonl`. It checks the emitted action and prints the
hook latency. It executes no command and makes no model call.

## Model A/B bench

`bench/ab/` measures the plugin on real shell tasks with a model. It compares
three config arms on the same model and the same reasoning variant:

| Arm | Config |
| --- | --- |
| `base` | Minimal OpenCode v2 config with the model and provider, no plugins |
| `harness` | `@vasilvestre/opencode-harness` with its plugins, shell-guard disabled |
| `harness+guard` | The same harness config plus the local `opencode-shell-guard` 1.3.0 |

Both harness arms use the repo copy of the harness and disable its bundled
shell-guard child. The guard arm loads the plugin from this repository and sets
its `log` option to a JSONL file per cell.

### Tasks

`bench/ab/tasks.mjs` defines five tasks. Each cell gets a fresh copy of its
fixture repo under `/tmp`.

| Task | Habit | Deterministic check |
| --- | --- | --- |
| `read-file` | Read a config file through the shell | `answer.txt` equals `4321` |
| `grep-repo` | Shell grep over a small repo | `found.txt` equals `nested/deep/three.txt` |
| `edit-typo` | Edit a file in place | `src/greeting.txt` matches the exact fixed text |
| `fix-test` | Run and fix a failing test | `node --test` passes, test file unchanged, `add` is correct |
| `subdir-build` | Run a command in a subdirectory | `packages/widget/dist/result.txt` equals `widget-2.4.1` |

The checks ignore prose, exit codes decide shell failures, and no LLM judges
success.

### How to run

```bash
node bench/ab/selftest.mjs
node bench/ab/run.mjs 0
node bench/ab/run.mjs 3
node bench/ab/run.mjs 3 --model opencode-go/subq-savant-1.4-free --timeout 300
node bench/ab/aggregate.mjs bench/ab/runs/<timestamp>
```

Options: `reps` (default 3), `--model`, `--tasks a,b`, `--arms a,b`,
`--run-dir DIR`, `--timeout SEC`, `--retries N`, `--retry-wait SEC`. Every cell
retries with exponential backoff. A run directory resumes when you pass
`--run-dir`; cells that completed with status `ok` are skipped.

Each run dir contains `meta.json`, `cells.jsonl`, `retries.log`, per-cell
transcripts, guard logs, config replicas in `arms/<arm>/`, and after the run
`results.json` and `results.md`. The results table has pass rate, mean tokens
input/output/reasoning/cache, mean cost, mean wall time, tool errors, nonzero
shell exits and guard events by action/kind. `results.md` also has sample
standard deviations and pass counts per task.

### Metrics

Tokens, cost and tool calls come from `~/.local/share/opencode/opencode.db`,
joined on the session id at the start of the `--format json` output. Tool calls
are counted per tool name and status; shell calls with a nonzero exit code are
counted separately. Guard events come from the plugin JSONL log.

### What this cannot prove

- Small cell counts (three repetitions per task per arm) separate a real effect
  from run-to-run noise only weakly. Read the standard deviations.
- Harness plugins other than shell-guard (plain-style, hashline-edit, todo
  enforcer, awf, LSP and the rest) change prompts and tools. Use the
  `harness` vs `harness+guard` comparison for the shell-guard effect, not
  `base` vs `harness+guard`.
- One model and one reasoning variant per comparison. Do not mix models in one
  table, and do not generalize to another model.
- Prompts for `read-file`, `grep-repo` and `subdir-build` name the shell so the
  guard fires. Natural prompts may use the read/grep/edit tools and never touch
  the hook.
- Wall time includes provider latency and OpenCode startup. Free models may
  rate-limit or time out.

Next:

```bash
node bench/ab/selftest.mjs
node bench/ab/run.mjs 3
```
