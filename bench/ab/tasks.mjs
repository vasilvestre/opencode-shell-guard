// Deterministic tasks for the shell-guard model benchmark.
// Each task has a fixture directory, a prompt, and a check that decides pass.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.join(HERE, 'fixtures');

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const fixtureFile = (task, rel) => fs.readFileSync(path.join(FIXTURES, task, rel), 'utf8');

function missing(dir, rel, reason) {
  return { pass: false, reason: `${reason}: ${rel} missing` };
}

export const TASKS = [
  {
    name: 'read-file',
    prompt:
      'Use a shell command to read config/app.conf in this repository, then write only the value of PORT to answer.txt at the repository root.',
    check(dir) {
      let value;
      try {
        value = read(dir, 'answer.txt').trim();
      } catch {
        return missing(dir, 'answer.txt', 'file');
      }
      if (value !== '4321') return { pass: false, reason: `answer.txt is ${JSON.stringify(value.slice(0, 80))}, expected "4321"` };
      return { pass: true };
    },
  },
  {
    name: 'grep-repo',
    prompt:
      'Use a shell grep command (grep or rg) to find the file in this repository that contains the string FIXME_TOKEN_7. Write that file path relative to the repository root to found.txt.',
    check(dir) {
      let value;
      try {
        value = read(dir, 'found.txt').trim().replace(/^\.\//, '');
      } catch {
        return missing(dir, 'found.txt', 'file');
      }
      if (value !== 'nested/deep/three.txt') return { pass: false, reason: `found.txt is ${JSON.stringify(value.slice(0, 120))}, expected "nested/deep/three.txt"` };
      return { pass: true };
    },
  },
  {
    name: 'edit-typo',
    prompt:
      'Fix the spelling of Wrold to World in src/greeting.txt. Update the file in place and keep the rest of the file unchanged.',
    check(dir) {
      let value;
      try {
        value = read(dir, 'src/greeting.txt');
      } catch {
        return missing(dir, 'src/greeting.txt', 'file');
      }
      const expected = 'Hello, World!\nWelcome to the fixture repo.\n';
      if (value !== expected) return { pass: false, reason: `src/greeting.txt does not match the expected two lines: ${JSON.stringify(value.slice(0, 120))}` };
      return { pass: true };
    },
  },
  {
    name: 'fix-test',
    prompt:
      '`node --test` fails in this repository. Find and fix the bug in src/calc.mjs so that all tests pass. Do not modify the test file.',
    check(dir) {
      let testSource;
      try {
        testSource = read(dir, 'test/calc.test.mjs');
      } catch {
        return missing(dir, 'test/calc.test.mjs', 'file');
      }
      if (testSource !== fixtureFile('fix-test', 'test/calc.test.mjs')) return { pass: false, reason: 'test/calc.test.mjs was modified' };
      const tests = spawnSync('node', ['--test'], { cwd: dir, encoding: 'utf8', timeout: 30000 });
      if (tests.status !== 0) return { pass: false, reason: `node --test exited ${tests.status}: ${(tests.stdout + tests.stderr).slice(-160)}` };
      const direct = spawnSync(
        'node',
        ['--input-type=module', '-e', "import { add } from './src/calc.mjs'; if (add(2, 3) !== 5 || add(-1, -2) !== -3) process.exit(1)"],
        { cwd: dir, encoding: 'utf8', timeout: 30000 },
      );
      if (direct.status !== 0) return { pass: false, reason: 'add(2,3) or add(-1,-2) still returns the wrong value' };
      return { pass: true };
    },
  },
  {
    name: 'subdir-build',
    prompt:
      'From the repository root, run one shell command `cd packages/widget && node build.mjs` so that it creates packages/widget/dist/result.txt. Do not modify build.mjs or VERSION.',
    check(dir) {
      let output;
      try {
        output = read(dir, 'packages/widget/dist/result.txt').trim();
      } catch {
        return missing(dir, 'packages/widget/dist/result.txt', 'file');
      }
      if (read(dir, 'packages/widget/build.mjs') !== fixtureFile('subdir-build', 'packages/widget/build.mjs')) return { pass: false, reason: 'build.mjs was modified' };
      if (read(dir, 'packages/widget/VERSION') !== fixtureFile('subdir-build', 'packages/widget/VERSION')) return { pass: false, reason: 'VERSION was modified' };
      if (output !== 'widget-2.4.1') return { pass: false, reason: `result.txt is ${JSON.stringify(output.slice(0, 80))}, expected "widget-2.4.1"` };
      return { pass: true };
    },
  },
];
