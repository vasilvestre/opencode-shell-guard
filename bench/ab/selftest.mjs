// Self-check for the model benchmark checks: every fixture fails before a fix
// and passes after the reference fix. Runs no model.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FIXTURES, TASKS } from './tasks.mjs';

const fixes = {
  'read-file': (dir) => fs.writeFileSync(path.join(dir, 'answer.txt'), '4321\n'),
  'grep-repo': (dir) => fs.writeFileSync(path.join(dir, 'found.txt'), 'nested/deep/three.txt\n'),
  'edit-typo': (dir) => fs.writeFileSync(path.join(dir, 'src/greeting.txt'), 'Hello, World!\nWelcome to the fixture repo.\n'),
  'fix-test': (dir) => fs.writeFileSync(path.join(dir, 'src/calc.mjs'), 'export function add(a, b) {\n  return a + b;\n}\n'),
  'subdir-build': (dir) =>
    assert.equal(spawnSync('node', ['build.mjs'], { cwd: path.join(dir, 'packages/widget') }).status, 0),
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-guard-ab-selftest-'));
try {
  for (const task of TASKS) {
    assert.ok(task.prompt && task.check, `${task.name} needs a prompt and a check`);
    const dir = path.join(root, task.name);
    fs.cpSync(path.join(FIXTURES, task.name), dir, { recursive: true });
    const before = task.check(dir);
    assert.equal(before.pass, false, `${task.name} must fail before the fix`);
    assert.ok(fixes[task.name], `${task.name} needs a reference fix`);
    fixes[task.name](dir);
    const after = task.check(dir);
    assert.equal(after.pass, true, `${task.name} must pass after the fix: ${after.reason}`);
    console.log(`ok ${task.name}`);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
