#!/usr/bin/env python3
"""Compares the arms of one or more runs: report.py [--json] RUN_DIR...

"failed" counts shell commands that ended with an error, "blocked" those the
plugin refused. Tokens, cost and time are medians per trial.
"""
import json, sys
from collections import Counter, defaultdict
from pathlib import Path
from statistics import median

as_json = '--json' in sys.argv
rows, events = defaultdict(list), defaultdict(Counter)
for run in (Path(a) for a in sys.argv[1:] if a != '--json'):
    for result in run.glob('*-s*/*__*/result.json'):
        trial = result.parent
        reward = ((json.loads(result.read_text()).get('verifier_result') or {}).get('rewards') or {}).get('reward')
        log = trial / 'agent/opencode-v2.txt'
        if reward is None or not log.exists():
            print(f'left out, no verdict: {trial}', file=sys.stderr)
            continue
        r, times = defaultdict(float, passed=reward == 1), []
        for line in log.read_text(errors='replace').splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            times.append(event.get('timestamp', 0))
            part = event.get('part') or {}
            if event.get('type') == 'step_finish':
                t = part['tokens']
                r['steps'] += 1
                r['input'] += t['input'] + t['cache']['read'] + t['cache']['write']
                r['output'] += t['output'] + t.get('reasoning', 0)
                r['cost'] += part.get('cost') or 0
            elif event.get('type') == 'tool_use':
                state = part['state']
                r['tools'] += 1
                if part['tool'] == 'shell':
                    meta = state.get('metadata') or {}
                    r['shell'] += 1
                    r['failed'] += state['status'] == 'error' or bool((meta.get('metadata') or meta).get('exit'))
                    r['blocked'] += 'shell-guard: ' in str(state.get('output') or state.get('error') or '')
        r['seconds'] = (max(times) - min(times)) / 1000 if times else 0
        arm, task = trial.parent.name.rsplit('-s', 1)[0], trial.name.split('__')[0]
        guard = trial / 'agent/shell-guard.jsonl'
        if guard.exists():
            for e in map(json.loads, guard.read_text().splitlines()):
                events['' if as_json else run.name, arm][f"{e.get('action')} {e.get('kind')}"] += 1
        for key in (task, 'all'):
            rows['' if as_json else run.name, key, arm].append(r)

if not as_json:
    print(f"{'run':22}{'task':10}{'arm':7}{'pass':>7}{'shell':>7}{'failed':>8}{'blocked':>8}{'tools':>7}{'steps':>7}{'input':>9}{'output':>8}{'cost $':>9}{'sec':>6}")
for (run, task, arm), r in sorted(rows.items()):
    total = lambda k: int(sum(x[k] for x in r))
    mid = lambda k: median(x[k] for x in r)
    if as_json:
        print(json.dumps({'case': task, 'arm': arm, 'trials': len(r), 'passes': total('passed'), 'shell': total('shell'), 'failed': total('failed'), 'blocked': total('blocked'),
                          'steps': mid('steps'), 'seconds': round(mid('seconds'), 1), 'cost': round(mid('cost'), 5), 'tokens': round(mid('input'))}))
    else:
        print(f"{run[:21]:22}{task:10}{arm:7}{total('passed'):>4}/{len(r):<2}{total('shell'):>7}{total('failed'):>8}{total('blocked'):>8}{mid('tools'):>7.0f}{mid('steps'):>7.0f}{mid('input'):>9.0f}{mid('output'):>8.0f}{mid('cost'):>9.4f}{mid('seconds'):>6.0f}")
if not as_json:
    for (run, arm), c in sorted(events.items()):
        print(run, arm, dict(c.most_common()))
