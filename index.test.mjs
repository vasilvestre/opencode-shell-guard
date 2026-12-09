import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractCwd, repeated, rewrite } from './index.js'

test('counts identical commands', () => {
  let s
  for (let i = 1; i <= 4; i++) s = repeated(s, 'git status', 1000)
  assert.equal(s.count, 4)
})

test('different command resets the count', () => {
  let s = repeated(undefined, 'git status', 1000)
  s = repeated(s, 'git status', 2000)
  s = repeated(s, 'git diff', 3000)
  assert.equal(s.count, 1)
})

test('a long gap resets the count', () => {
  let s = repeated(undefined, 'cargo test', 0)
  s = repeated(s, 'cargo test', 200_000)
  assert.equal(s.count, 1)
})

test('leaves rtk commands alone', () => {
  assert.equal(rewrite('rtk git status'), 'rtk git status')
})

test('unknown and missing commands pass through', () => {
  assert.equal(rewrite('some-command-that-does-not-exist --x'), 'some-command-that-does-not-exist --x')
})

test('a leading cd becomes the cwd', () => {
  assert.deepEqual(extractCwd('cd /tmp && ls -la', '/repo'), { cwd: '/tmp', command: 'ls -la' })
  assert.deepEqual(extractCwd('cd sub&&git status', '/repo'), { cwd: '/repo/sub', command: 'git status' })
})

test('a cd that a shell must evaluate stays', () => {
  assert.equal(extractCwd('cd "$HOME/x" && ls', '/repo'), null)
  assert.equal(extractCwd('cd ~/x && ls', '/repo'), null)
  assert.equal(extractCwd('cd - && ls', '/repo'), null)
  assert.equal(extractCwd('cd * && ls', '/repo'), null)
  assert.equal(extractCwd('cd "my dir" && ls', '/repo'), null)
  assert.equal(extractCwd('ls && cd /tmp', '/repo'), null)
  assert.equal(extractCwd('cd /tmp; ls', '/repo'), null)
})
