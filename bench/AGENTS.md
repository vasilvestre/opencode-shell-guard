# AGENTS.md: benchmark suite

Two benches live here. `bench/run.mjs` drives the hook on fixed strings and runs
no model. `bench/ab/` runs a real model against fixture repos across three
config arms. Do not change the plugin or its tests to make a bench pass.

## Where to look

| Task | Location | Notes |
| ---- | -------- | ----- |
| Hook-only bench | `run.mjs` + `fixtures.jsonl` | No model, fixed command strings |
| Model A/B driver | `ab/run.mjs` | Builds replicas, runs cells, writes `ab/runs/<timestamp>/` |
| Tasks and checks | `ab/tasks.mjs` | Five deterministic tasks |
| Task fixtures | `ab/fixtures/` | Copied fresh for every cell |
| Aggregator | `ab/aggregate.mjs` | Reads `cells.jsonl`, writes `results.json` and `results.md` |
| Self-check | `ab/selftest.mjs` | Checks fail before each fix and pass after it |

## Commands

```bash
node bench/run.mjs                     # hook bench, no model
node bench/ab/selftest.mjs             # verify task checks
node bench/ab/run.mjs 0                # build and verify the three replicas
node bench/ab/run.mjs 3                # main model, 5 tasks x 3 arms x 3 reps
node bench/ab/aggregate.mjs ab/runs/<timestamp>
```

## Gotchas

- The live config `~/.config/opencode/opencode.jsonc` is read only for the
  `opencode-go` provider model definitions. Never edit it.
- Each cell gets a config replica under the run directory, selected through
  `XDG_CONFIG_HOME`, and runs from `/tmp` with `--standalone --archived
  --format json`. Do not set `XDG_DATA_HOME`: auth lives under `~/.local/share`.
- Every MCP server injected by a plugin is stubbed and marked `disabled: true`
  before the first cell runs.
- Fixture copies live under `/tmp/opencode-shell-guard-bench/`, not inside the
  repository, so opencode cannot load an ancestor `AGENTS.md`.
- The `harness+guard` arm loads the local plugin directory at version 1.3.0 and
  disables the bundled copy inside the harness. Both harness arms use the same
  harness config.

## Limits

A grid with one repetition per task proves the pipeline works, not that a
difference is real. State the cell counts and name the noise. An LLM never
decides pass or fail.
