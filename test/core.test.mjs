// Prices, the shared session helpers, and the archive.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { mergeArchive } from '../src/archive.mjs';
import { openAhead, readLines } from '../src/fsutil.mjs';
import { scanGit } from '../src/git.mjs';
import { costOf, isLocal, modelName, modelTier, priceFor, vendorOf } from '../src/pricing.mjs';
import { addTurn, finish, humanText, newSession, recordPrompt, recordTool, toMs, toolKind } from '../src/session.mjs';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);
const NOON = new Date(2026, 5, 1, 12, 0, 0).getTime();
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckcode-core-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};

test('Claude prices follow the published table', () => {
  assert.deepEqual(priceFor('claude-opus-5-5'), { input: 4, output: 20, read: 0.2, write5m: 5, write1h: 8 });
  // 1M each of input, output, cache read, 5-minute write and 1-hour write, plus ten web searches
  near(costOf('claude-opus-5-5', { in: 1e6, out: 1e6, cr: 1e6, cw5: 1e6, cw1: 1e6, web: 10 }), 4 + 20 + 0.2 + 5 + 8 + 0.1);
  near(costOf('claude-opus-5-5', { in: 1e6, fast: true }), 8);
  assert.deepEqual(priceFor('claude-opus-5-6'), priceFor('claude-opus-5-5'));
  assert.deepEqual(priceFor('claude-sonnet-5-6'), priceFor('claude-sonnet-5-5'));
  near(costOf('claude-opus-5-6', { out: 1e6, fast: true }), 40);
  assert.equal(priceFor('claude-opus-5-7'), null); // not guessed from its neighbours
  near(costOf('claude-haiku-5-5', { in: 50_000, out: 1000 }), 0.005 + 0.0005);
  near(costOf('claude-haiku-5-5', { in: 200_000, out: 1000 }), 0.1 + 0.0025);
});

test('other labs come from the snapshot, local models are free, unknown ones cost what the harness said', () => {
  assert.equal(priceFor('gpt-6.3-astra', 'openai').input, 8);
  near(costOf('gpt-6.3-astra', { in: 1e6, out: 1e6 }, { provider: 'openai' }), 48);
  assert.equal(isLocal('qwen2.5-coder:32b', 'ollama'), true);
  assert.equal(costOf('qwen2.5-coder:32b', { in: 1e9, out: 1e9 }, { provider: 'ollama' }), 0);
  assert.equal(priceFor('mystery-model-9'), null);
  assert.equal(costOf('mystery-model-9', { in: 1e6 }), 0);
  assert.equal(costOf('mystery-model-9', { in: 1e6 }, { reported: 1.5 }), 1.5);
});

test('models get a readable name, a lab and a tier', () => {
  assert.equal(modelName('claude-fable-5-2'), 'Fable 5.2');
  assert.equal(modelName('gpt-6.3-astra'), 'GPT-6.3 Astra');
  assert.equal(vendorOf('claude-opus-5-5'), 'Anthropic');
  assert.equal(vendorOf('gpt-6.3-astra', 'openai'), 'OpenAI');
  assert.equal(vendorOf('mystery-model-9'), 'Unknown lab');
  assert.equal(modelTier('claude-opus-5-5'), 'flagship');
  assert.equal(modelTier('claude-haiku-5-5'), 'small');
  assert.equal(modelTier('qwen2.5-coder:32b', 'ollama'), 'local');
});

test('a turn adds tokens, cost, a day bucket and active time', () => {
  const session = newSession('codex', 'abc');
  assert.equal(session.id, 'codex:abc');
  addTurn(session, { ts: NOON, model: 'gpt-6.3-astra', provider: 'openai', usage: { in: 1000, out: 500, cr: 4000, think: 200 } });
  addTurn(session, { ts: NOON + 60_000, model: 'gpt-6.3-astra', provider: 'openai', usage: { in: 10, out: 5 }, side: true });
  addTurn(session, { ts: NOON + 120_000, model: 'gpt-6.3-astra', provider: 'openai', usage: { in: 10, out: 5 } });
  const totals = session.models['gpt-6.3-astra'];
  assert.deepEqual([totals.in, totals.out, totals.cr, totals.think, totals.turns], [1020, 510, 4000, 200, 3]);
  assert.deepEqual([session.turns, session.sideTurns], [2, 1]);
  assert.equal(session.days['2026-06-01'].tok, 1000 + 500 + 4000 + 15 + 15);
  assert.equal(session.activeMs, 120_000); // the side turn does not count as the person being there
  near(session.cost, (1020 * 8 + 510 * 40 + 4000 * 0.4) / 1e6);
  assert.equal(finish(session), true);
  assert.equal(finish(newSession('codex', 'empty')), false);
});

test('prompts are measured, and a paste does not count as the person talking', () => {
  const session = newSession('claude-code', 'p');
  recordPrompt(session, NOON, 'no, just fix it please. why is it still broken?');
  recordPrompt(session, NOON + 1000, 'WHY DID YOU DELETE THE ENV FILE');
  recordPrompt(session, NOON + 2000, `${'please fix '.repeat(400)}`); // 800 words: a paste
  recordPrompt(session, NOON + 3000, null); // counted, unreadable
  assert.equal(session.prompts, 4);
  assert.equal(session.typed, 3);
  assert.equal(session.words, 10 + 7 + 300);
  assert.equal(session.longest, 800);
  assert.deepEqual(session.tells, { fix: 1, just: 1, still: 1, why: 2, broken: 1, please: 1 });
  assert.equal(session.startsNo, 1);
  assert.equal(session.shouting, 1);
  assert.equal(session.questions, 1);
  assert.equal(session.hours[12], 4);
  assert.equal(session.firstPrompt, 'no, just fix it please. why is it still broken?');
});

test('harness-injected text is not something the person typed', () => {
  assert.equal(humanText('<system-reminder>be good</system-reminder>'), '');
  assert.equal(humanText('<ide_selection>x</ide_selection> make it blue'), 'make it blue');
  assert.equal(humanText('Caveat: the messages below were generated'), '');
  assert.equal(humanText(null), '');
});

test('tools from every harness land in the same few kinds', () => {
  assert.equal(toolKind('Bash'), 'Shell');
  assert.equal(toolKind('run_shell_command'), 'Shell');
  assert.equal(toolKind('exec'), 'Scripts');
  assert.equal(toolKind('apply_patch'), 'Edit');
  assert.equal(toolKind('mcp__github__create_issue'), 'MCP tools');
  assert.equal(toolKind('TodoWrite'), 'Planning');
  assert.equal(toolKind('SomethingNew'), 'SomethingNew');
});

test('shell habits and written lines are counted', () => {
  const session = newSession('claude-code', 't');
  recordTool(session, 'Bash', { command: 'rm -rf node_modules && npm install' });
  recordTool(session, 'Bash', { command: 'git push --force origin main' });
  recordTool(session, 'Bash', { command: 'git commit -m "x" --no-verify' });
  recordTool(session, 'Bash', { command: 'git reset --hard HEAD~1' });
  recordTool(session, 'Bash', { command: 'sudo rm thing' });
  recordTool(session, 'run_command', { CommandLine: 'ls -la' });
  recordTool(session, 'Write', { content: 'a\nb\nc' });
  recordTool(session, 'Edit', { old_string: 'a', new_string: 'a\nb' });
  recordTool(session, 'apply_patch', '*** Begin Patch\n--- a/x\n+++ b/x\n+one\n+two\n-three\n*** End Patch');
  assert.deepEqual(session.shell, { n: 6, rmrf: 1, force: 1, sudo: 1, reset: 1, noverify: 1 });
  assert.deepEqual([session.added, session.removed], [3 + 2 + 2, 1 + 1]);
  assert.deepEqual(session.tools, { Shell: 6, Write: 1, Edit: 2 });
});

test('timestamps in any of the usual spellings become milliseconds', () => {
  assert.equal(toMs(1_780_000_000), 1_780_000_000_000);
  assert.equal(toMs(1_780_000_000_000), 1_780_000_000_000);
  assert.equal(toMs('2026-06-01 12:00:00'), Date.UTC(2026, 5, 1, 12));
  assert.equal(toMs('2026-06-01T12:00:00Z'), Date.UTC(2026, 5, 1, 12));
  assert.ok(Number.isNaN(toMs('')));
});

test('lines are split on newlines only, wherever the chunks fall', async (t) => {
  const file = path.join(tmp(t), 'log.jsonl');
  const records = [{ text: 'a\u2028b\u2029c' }, { text: 'é'.repeat(1024 * 1024) }, { text: 'windows' }, { text: 'no newline after this' }];
  const [first, long, crlf, last] = records.map((record) => JSON.stringify(record));
  fs.writeFileSync(file, `${first}\n${long}\n${crlf}\r\n${last}`);
  const read = [];
  for await (const line of readLines(file)) read.push(JSON.parse(line));
  assert.deepEqual(read, records);
  for await (const line of readLines(`${file}.missing`)) assert.fail(line);

  // Opened early, still read in order, and one that vanished in the meantime is just empty.
  const counts = [];
  for (const { file: name, lines } of openAhead([{ file }, { file: `${file}.missing` }, { file }], 2)) {
    let n = 0;
    for await (const _ of lines) n++;
    counts.push([name === file, n]);
  }
  assert.deepEqual(counts, [[true, 4], [false, 0], [true, 4]]);
});

test('git history is counted per repository, with the agents that signed it', async (t) => {
  const dir = tmp(t);
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=T', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
  const dirs = ['one', 'two', 'three'].map((name) => path.join(dir, name));
  dirs.forEach((repo, index) => {
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    git(repo, 'init', '-q');
    git(repo, 'config', 'user.email', 't@example.com');
    for (let n = 0; n <= index; n++) git(repo, 'commit', '-q', '--allow-empty', '-m', 'fix');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'wip\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
  });
  const plain = path.join(dir, 'plain');
  fs.mkdirSync(plain);
  const steps = [];
  const found = await scanGit([...dirs, path.join(dirs[0], 'src'), plain], { onProgress: (done, total) => steps.push([done, total]) });
  assert.deepEqual(found.repos.map((repo) => [path.basename(repo.root), repo.commits, repo.ai]), [['one', 2, 1], ['two', 3, 1], ['three', 4, 1]]);
  assert.equal(found.byDir[path.join(dirs[0], 'src')], found.byDir[dirs[0]]);
  assert.equal(found.byDir[plain], null);
  assert.deepEqual(steps, [[1, 3], [2, 3], [3, 3]]);
});

test('the archive brings back sessions whose logs are gone, and keeps the file private', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckcode-archive-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const a = { ...newSession('codex', 'a'), turns: 1 };
  const b = { ...newSession('codex', 'b'), turns: 2 };
  assert.equal(mergeArchive([a, b], { dir, label: '2026' }).recovered, 0);
  const later = mergeArchive([b], { dir, label: '2026' });
  assert.equal(later.recovered, 1);
  assert.deepEqual(later.sessions.map((session) => [session.id, Boolean(session.archived)]), [['codex:b', false], ['codex:a', true]]);
  assert.equal(mergeArchive([b], { dir, label: '2025' }).recovered, 0); // each year has its own file
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'archive-2026.json')).mode & 0o777, 0o600);
});

test('an archive that cannot be read is set aside, not overwritten', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'archive-2026.json'), '{"version":99,"sessions":{"codex:old":{}}}');
  mergeArchive([{ ...newSession('codex', 'new'), turns: 1 }], { dir, label: '2026' });
  const kept = fs.readdirSync(dir).filter((name) => name.endsWith('.bak'));
  assert.equal(kept.length, 1);
  assert.match(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), /codex:old/);

  // One that cannot be opened at all (a folder stands in for a locked file) is left where it is.
  fs.mkdirSync(path.join(dir, 'archive-2025.json'));
  assert.equal(mergeArchive([newSession('codex', 'new')], { dir, label: '2025' }).sessions.length, 1);
  assert.ok(fs.statSync(path.join(dir, 'archive-2025.json')).isDirectory());
});

test('sessions archived before their model had a price are priced later', (t) => {
  const dir = tmp(t);
  const session = newSession('claude-code', 'early');
  addTurn(session, { ts: NOON, model: 'claude-opus-5-6', provider: 'anthropic', usage: { in: 1e6, out: 1e6 } });
  addTurn(session, { ts: NOON + 864e5, model: 'claude-opus-5-5', provider: 'anthropic', usage: { out: 2e6 } });
  const paid = structuredClone(session);
  session.cost -= 24; // as a version without the price would have saved it
  session.models['claude-opus-5-6'].cost = 0;
  session.days['2026-06-01'].cost = 0;
  mergeArchive([session], { dir, label: '2026' });
  const [back] = mergeArchive([], { dir, label: '2026' }).sessions;
  near(back.cost, paid.cost);
  near(back.models['claude-opus-5-6'].cost, 24);
  near(Object.values(back.days).reduce((sum, day) => sum + day.cost, 0), paid.cost);
  near(mergeArchive([], { dir, label: '2026' }).sessions[0].cost, paid.cost); // once, not every time
});

test('--all also sees the years that were archived one at a time', (t) => {
  const dir = tmp(t);
  mergeArchive([{ ...newSession('codex', 'a'), turns: 1 }], { dir, label: '2025' });
  mergeArchive([{ ...newSession('codex', 'b'), turns: 1 }], { dir, label: '2026' });
  const all = mergeArchive([{ ...newSession('codex', 'c'), turns: 1 }], { dir, label: 'all' });
  assert.deepEqual(all.sessions.map((session) => session.id).sort(), ['codex:a', 'codex:b', 'codex:c']);
  // c went on after that, and only the yearly scan saw it
  mergeArchive([{ ...newSession('codex', 'c'), turns: 50 }], { dir, label: '2026' });
  assert.equal(mergeArchive([], { dir, label: 'all' }).sessions.find((session) => session.id === 'codex:c').turns, 50);
});
