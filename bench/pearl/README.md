# Does the shell guard save anything?

Five tasks that lean on the shell, run with [pearl](https://github.com/vasilvestre/pearl).

| Task | What it tries |
| --- | --- |
| `rename` | A rename over 25 files, where `sed -i` is the easy way |
| `vendored` | An answer inside `node_modules`, which `grep` sees and `rg` skips |
| `history` | A full commit hash, while rtk shortens `git log` |
| `suite` | Three bugs under 300 tests, with a long output |
| `logs` | A question over 18,000 log lines |

| Arm | Plugin |
| --- | --- |
| `bare` | None |
| `hint` | Only its sentence in the system prompt |
| `hook` | Only the rewrites and refusals |
| `before` | An earlier version, complete: 1.4.2, then 1.4.3 for the last series |
| `guard` | This version, complete |

## Results

2026-12-24, OpenCode 2.6.3, five trials per task and arm. All 700 trials passed.
Each figure compares an arm with `bare` in the same series, task by task, with a
95% interval.

| Version | Model | Tokens read | Cost | Time | Tool calls |
| --- | --- | --- | --- | --- | --- |
| 1.4.2 | `muse-ember-1.1` | +55% (+37 to +73) | +64% (+44 to +85) | +47% (+29 to +65) | +94% (+65 to +122) |
| 1.4.2 | `deepseek-flash` | +38% (+27 to +48) | +38% (+25 to +52) | +32% (+16 to +49) | +103% (+81 to +124) |
| 1.4.3 | `muse-ember-1.1` | -5% (-15 to +7) | +4% (-8 to +18) | +9% (-7 to +28) | +24% (+12 to +37) |
| 1.4.3 | `deepseek-flash` | -3% (-11 to +5) | +1% (-7 to +10) | +3% (-10 to +19) | +15% (+3 to +28) |
| 1.4.3, again | `muse-ember-1.1` | +0% (-9 to +12) | +10% (-3 to +25) | +18% (+4 to +35) | +45% (+25 to +71) |
| 1.4.3, again | `deepseek-flash` | +10% (+1 to +18) | +74% (+50 to +103) | +33% (+16 to +50) | +67% (+49 to +86) |
| 1.4.4 | `muse-ember-1.1` | -11% (-21 to +1) | -20% (-30 to -9) | -2% (-13 to +12) | +6% (-9 to +25) |
| 1.4.4 | `deepseek-flash` | +13% (+4 to +22) | +10% (-4 to +28) | +16% (+2 to +31) | +29% (+17 to +42) |

- 1.4.2 refused a whole chain or loop for one file read inside it: 53 of 58
  refusals in the first series. The model then opened the files one by one.
- 1.4.2 turned `grep "a\|b"` into an `rg` search that finds nothing, without an error.
- The sentence of 1.4.3 asks for the edit tool instead of `sed -i`, so the models often
  rename file by file. `deepseek-flash` did it in no trial of one series and in all of the next:
  that is why the two 1.4.3 lines differ so much.
- The sentence of 1.4.4 names `perl -pi` for the same change in many files. In that series
  all ten renames took one command, against none with 1.4.3. Over the five tasks it costs
  28% less than 1.4.3 with `muse-ember-1.1` (21 to 34) and 37% less with `deepseek-flash`
  (27 to 45).
- Outside `rename`, `deepseek-flash` read 16% more tokens with 1.4.4 than with 1.4.3
  (5 to 29). We do not know why.

An earlier series gave 1.4.2 a smaller gap, +12% and +4% tokens: with five trials
per task the size moves a lot. The tasks are short. Long sessions, and a model stuck
on one command, are not tested.

## Run it

You need Docker, pearl, `rtk`, and a pearl suite whose `base` names your model.

```bash
npm install
python3 bench/pearl/prepare.py SUITE.json
pearl run bench/pearl/.work/suite.json --name guard
python3 bench/pearl/report.py jobs/guard
```

`prepare.py` builds the images, links the tasks into Harbor's cache under
`shell-guard/`, and checks that each test refuses the project as it starts and
accepts it once solved.
