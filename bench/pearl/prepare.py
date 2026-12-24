#!/usr/bin/env python3
"""Writes the tasks, their images and the pearl suite in .work/.

  prepare.py SUITE.json

SUITE.json is a pearl suite; its `base` gives the model and the provider.
Then checks, without a model, that each test refuses the project as it starts
and accepts it once solved.
"""
import json, random, shutil, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

here = Path(__file__).resolve().parent
work = here / '.work'
ONE_COMMIT = 'git add -A && git commit -q -m "chore: start"\n'
VERDICT = ' && echo 1 > /logs/verifier/reward.txt || echo 0 > /logs/verifier/reward.txt\n'


def rename():
    """Many files, and a longer name that must stay: made for `sed -i`, which the plugin refuses."""
    source = lambda i, name: (
        f"import {{ {name}, getUserName }} from '../users.js'\n\nexport function page{i:02}(id) {{\n"
        f"  const user = {name}(id)\n  return `${{getUserName(user)}} on page {i}`\n}}\n")
    users = lambda name: (f"export function {name}(id) {{\n  return {{ id, name: `user-${{id}}` }}\n}}\n\n"
                          "export function getUserName(user) {\n  return user.name\n}\n")
    files = lambda name: {'src/users.js': users(name)} | {f'src/pages/page{i:02}.js': source(i, name) for i in range(24)}
    return dict(
        ask='Rename the function `getUser` to `fetchUser` in the whole project in /app. Change nothing else.',
        project=files('getUser') | {'package.json': '{"type": "module"}\n'},
        tests={f'expected/{k}': v for k, v in files('fetchUser').items()},
        test='diff -r /app/src /tests/expected/src > /logs/verifier/diff.txt 2>&1',
        solve=r"grep -rl getUser src | xargs sed -i 's/\bgetUser\b/fetchUser/g'")


def vendored():
    """The answer sits in an ignored folder: `grep -r` sees it, `rg` does not."""
    lib = 'node_modules/acme-http/'
    files = {f'{lib}lib/part{i:02}.js': f"'use strict'\nexports.part{i:02} = (request) => ({{ ...request, step: {i} }})\n" for i in range(20)}
    files |= {
        f'{lib}package.json': '{"name": "acme-http", "version": "3.1.4", "main": "lib/index.js"}\n',
        f'{lib}lib/index.js': "'use strict'\nconst { limits } = require('./internal/limits')\nexports.request = (url, options = {}) => send(url, { ...limits, ...options })\n",
        f'{lib}lib/internal/limits.js': "'use strict'\n// Milliseconds.\nexports.limits = { requestTimeout: 47500, idleSocket: 15000, retryDelay: 250 }\n",
        'src/client.js': "const http = require('acme-http')\n\nexports.load = (id) => http.request(`https://api.example.com/items/${id}`)\n",
        'package.json': '{"dependencies": {"acme-http": "3.1.4"}}\n', '.gitignore': 'node_modules/\n'}
    return dict(
        ask='The project in /app calls the `acme-http` library without any option. After how many milliseconds does the library time out a request then? Write only the number to /app/answer.txt.',
        project=files, test='[ "$(tr -d "[:space:]" < /app/answer.txt)" = 47500 ]', solve='echo 47500 > answer.txt')


def history():
    """The answer is a full commit hash: made for compacted `git log` output."""
    rates = {0: '0.196', 31: '0.2', 58: '0.21', 97: '0.2'}
    lines, rate = [], None
    for i in range(120):
        rate = rates.get(i, rate)
        lines.append(f"printf 'export const VAT = {{\\n  DE: 0.19,\\n  FR: {rate},\\n  step: {i},\\n}}\\n' > src/tax.js; echo 'note {i}' >> CHANGES.md; git add -A; "
                     f"GIT_AUTHOR_DATE='2026-01-01T00:00:00Z' GIT_COMMITTER_DATE='2026-01-01T00:00:00Z' git commit -q -m 'chore: update {i}'")
    return dict(
        ask='In the Git repository /app, one commit raised the French VAT rate in `src/tax.js` from 0.2 to 0.21. Write only its full 40-character hash to /app/answer.txt.',
        project={'src/.keep': '', '.gitignore': 'answer.txt\n'}, history='\n'.join(lines) + '\n',
        test='''[ "$(tr -d "[:space:]" < /app/answer.txt)" = "$(git -C /app log --format=%H --grep='^chore: update 58$')" ]''',
        solve="git log --format=%H --grep='^chore: update 58$' > answer.txt")


def suite():
    """Three bugs under 300 tests: a long test output."""
    good = {'round': ('value', 'Math.round(value * 100) / 100'), 'clamp': ('value', 'Math.min(100, Math.max(0, value))'), 'odd': ('value', 'Math.abs(value % 2) === 1')}
    bad = {'round': 'Math.floor(value * 100) / 100', 'clamp': 'Math.min(100, value)', 'odd': 'value % 2 === 1'}
    names = list(good) + [f'plus{i}' for i in range(9)]
    body = lambda n, broken: bad[n] if broken and n in bad else good[n][1] if n in good else f'value + {n[4:]}'
    module = lambda n, broken: f'export function {n}(value) {{\n  return {body(n, broken)}\n}}\n'
    expect = {'round': lambda v: round(v * 1.005 + 1e-9, 2), 'clamp': lambda v: min(100, max(0, v)), 'odd': lambda v: v % 2 == 1}
    def test(n):
        out = f"import assert from 'node:assert/strict'\nimport {{ test }} from 'node:test'\nimport {{ {n} }} from '../src/{n}.js'\n\n"
        for k in range(25):
            v = k * 9 - 50
            arg, want = (f'{k}.126', f'{k}.13') if n == 'round' else (v, json.dumps(expect[n](v)) if n in expect else v + int(n[4:]))
            out += f"test('{n} of {arg}', () => assert.equal({n}({arg}), {want}))\n"
        return out
    tests = {f'test/{n}.test.js': test(n) for n in names}
    return dict(
        ask='Some tests of the project in /app fail when you run `npm test`. Fix the code in `src/` so that they all pass. Do not change the tests.',
        project={f'src/{n}.js': module(n, True) for n in names} | tests | {'package.json': '{"type": "module", "scripts": {"test": "node --test"}}\n'},
        tests={f'expected/{k}': v for k, v in tests.items()},
        test='diff -r /app/test /tests/expected/test && (cd /app && node --test > /logs/verifier/test.txt 2>&1)',
        solve='\n'.join(f"cat > src/{n}.js <<'X'\n{module(n, False)}X" for n in bad))


def logs():
    """A question over large files: pipes, counts and long lines."""
    draw = random.Random(7)
    paths = ['/', '/cart', '/checkout', '/checkout/confirm', '/search', '/login']
    files, hits = {}, []
    for day in range(1, 7):
        rows = []
        for n in range(3000):
            path, status, took = draw.choice(paths), draw.choice([200] * 12 + [301, 404, 500, 502, 503]), draw.randint(3, 9000)
            trace = f'{draw.getrandbits(48):012x}'
            rows.append(f'2026-12-{day:02}T{n // 125:02}:{n % 60:02}:00Z method=GET path={path} status={status} took={took}ms trace={trace}')
            if path == '/checkout' and status >= 500:
                hits.append((took, trace))
        files[f'logs/2026-12-{day:02}.log'] = '\n'.join(rows) + '\n'
    slowest = max(hits)[1]
    return dict(
        ask='The files in /app/logs are access logs. Among the requests to exactly `/checkout` that ended with a 5xx status, over all the days: how many are there, and what is the trace ID of the slowest one? '
            'Write them to /app/answer.txt on one line: the count, a space, the trace ID.',
        project=files, test=f'[ "$(xargs < /app/answer.txt)" = "{len(hits)} {slowest}" ]', solve=f'echo "{len(hits)} {slowest}" > answer.txt')


TASKS = {f.__name__: f for f in (rename, vendored, history, suite, logs)}


def build(name):
    spec, root = TASKS[name](), work / 'tasks' / name
    image = f'shell-guard-bench/{name}:1'
    files = {f'project/{k}': v for k, v in spec['project'].items()} | {f'tests/{k}': v for k, v in spec.get('tests', {}).items()} | {
        'history.sh': spec.get('history', ONE_COMMIT),
        'tests/test.sh': '#!/usr/bin/env bash\n{ ' + spec['test'] + '; } 2> /dev/null' + VERDICT,
        'instruction.md': spec['ask'] + '\n',
        'task.toml': f'schema_version = "1.1"\n\n[task]\nname = "shell-guard/{name}"\ndescription = {json.dumps(TASKS[name].__doc__)}\n\n'
        '[agent]\ntimeout_sec = 600.0\n\n[verifier]\ntimeout_sec = 60.0\n\n'
        f'[environment]\ndocker_image = "{image}"\ncpus = 1\nmemory_mb = 2048\nallow_internet = true\n'}
    for path, content in files.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text(content)
    shutil.copy(shutil.which('rtk'), root / 'rtk')
    subprocess.run(['docker', 'build', '-q', '-f', here / 'Dockerfile', '-t', image, root], check=True, stdout=subprocess.DEVNULL)
    # pearl reads tasks from Harbor's cache only.
    link = Path.home() / '.cache/harbor/tasks/packages/shell-guard' / name / 'local'
    link.parent.mkdir(parents=True, exist_ok=True)
    link.unlink(missing_ok=True)
    link.symlink_to(root)
    for solve, want in (('true', '0'), (spec['solve'], '1')):
        got = subprocess.run(['docker', 'run', '--rm', '-i', '-v', f'{root / "tests"}:/tests:ro', image, 'bash', '-c',
                              f'mkdir -p /logs/verifier; {solve}\nbash /tests/test.sh; cat /logs/verifier/reward.txt'], capture_output=True, text=True).stdout.split()[-1:]
        if got != [want]:
            raise SystemExit(f'{name}: the test gives {got}, not {want}, with: {solve[:60]}')
    return name


if __name__ == '__main__':
    base = json.loads(Path(sys.argv[1]).read_text())['base']
    shutil.rmtree(work, ignore_errors=True)
    with ThreadPoolExecutor() as pool:
        print('checked:', ', '.join(pool.map(build, TASKS)))
    plugin = work / 'plugin'
    plugin.mkdir()
    shutil.copytree(here.parent.parent / 'node_modules', plugin / 'node_modules')
    for name in ('index.js', 'package.json'):
        shutil.copy(here.parent.parent / name, plugin)
    # The last version that refused a read inside a chain or a loop.
    shutil.copytree(plugin, work / 'before')
    (work / 'before/index.js').write_bytes(subprocess.run(['git', '-C', here, 'show', 'v1.4.2:index.js'], check=True, capture_output=True).stdout)
    (work / 'hint').mkdir()
    shutil.copy(here / 'hint.js', work / 'hint/index.js')
    (work / 'hint/package.json').write_text('{"name": "bench-hint", "type": "module", "main": "./index.js"}')

    environment = base['environment']
    environment['extra_docker_compose'] = [c for c in environment.get('extra_docker_compose', []) if 'ready-images' not in c]
    environment['mounts'] = environment.get('mounts', []) + [
        {'type': 'bind', 'source': str(work / name), 'target': f'/opt/{name}', 'read_only': True} for name in ('plugin', 'before', 'hint')]
    base['datasets'] = [{'name': 'shell-guard'}]
    arm = lambda *plugins: {'agents': [{'kwargs': {'opencode_config': {'plugins': list(plugins)}}}]}
    guard = lambda package='/opt/plugin', **options: {'package': package, 'options': {'log': '/logs/agent/shell-guard.jsonl', **options}}
    (work / 'suite.json').write_text(json.dumps({
        'base': base,
        'arms': {'bare': arm(), 'hint': arm({'package': '/opt/hint'}), 'hook': arm(guard(hint=False)), 'before': arm(guard('/opt/before')), 'guard': arm(guard())},
        'tasks': {'all': [f'shell-guard/{name}' for name in TASKS]},
        'samples': 5,
        'slots': 8,
    }, indent=2))
    print(work / 'suite.json')
