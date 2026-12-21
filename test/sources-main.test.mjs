// The three readers checked against real logs, pinned with small invented fixtures.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import antigravity from '../src/sources/antigravity.mjs';
import claude from '../src/sources/claude.mjs';
import codex from '../src/sources/codex.mjs';
import { SOURCES, harnessName, scanAll } from '../src/sources/index.mjs';

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckcode-main-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};
const write = (file, records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
};
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);
const at = (minute) => new Date(2026, 5, 1, 12, minute).toISOString();
const YEAR = { from: new Date(2026, 0, 1).getTime(), to: new Date(2027, 0, 1).getTime() };

test('every source has the same contract', () => {
  assert.equal(SOURCES.length, 11);
  for (const source of SOURCES) {
    assert.match(source.id, /^[a-z-]+$/);
    assert.equal(typeof source.name, 'string');
    assert.equal(typeof source.verified, 'boolean');
    assert.ok(Array.isArray(source.roots()));
    assert.equal(typeof source.scan, 'function');
  }
  assert.equal(harnessName('claude-code'), 'Claude Code');
  assert.equal(harnessName('roo-code'), 'Roo Code');
});

test('Claude Code: one response written over several lines is counted once', async (t) => {
  const dir = tmp(t);
  const opus = (output) => ({
    type: 'assistant',
    sessionId: 's1',
    timestamp: at(1),
    effort: 'xhigh',
    message: {
      id: 'msg_1',
      model: 'claude-opus-5-5',
      usage: { input_tokens: 100, output_tokens: output, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, cache_creation: { ephemeral_1h_input_tokens: 50 } },
      content: [{ type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'npm test' } }],
    },
  });
  write(path.join(dir, '-work-app', 's1.jsonl'), [
    { type: 'user', sessionId: 's1', timestamp: at(0), cwd: '/work/app', gitBranch: 'main', message: { role: 'user', content: 'please fix the login bug' } },
    opus(10),
    opus(60),
    { type: 'user', sessionId: 's1', timestamp: at(2), message: { content: [{ type: 'tool_result', is_error: true }] }, permissionDecision: { decision: 'accept', reasonType: 'classifier' } },
    { type: 'user', sessionId: 's1', timestamp: at(3), message: { content: '[Request interrupted by user]' } },
    { type: 'user', sessionId: 's1', timestamp: at(4), message: { content: '<command-name>/compact</command-name>' } },
    { type: 'system', sessionId: 's1', timestamp: at(5), subtype: 'compact_boundary', compactMetadata: { preTokens: 150_000, postTokens: 20_000 } },
    { type: 'assistant', sessionId: 's1', timestamp: at(6), isSidechain: true, message: { id: 'msg_2', model: 'claude-haiku-5-5', usage: { input_tokens: 10, output_tokens: 5 } } },
    { type: 'assistant', sessionId: 's1', timestamp: at(7), message: { id: 'msg_3', model: '<synthetic>', usage: { input_tokens: 999 } } },
    { type: 'assistant', sessionId: 's1', timestamp: '2025-03-01T10:00:00Z', message: { id: 'msg_old', model: 'claude-opus-5-5', usage: { input_tokens: 5000 } } },
    { type: 'custom-title', sessionId: 's1', customTitle: 'Login bug' },
  ]);
  // A resumed session carries a copy of the earlier response.
  write(path.join(dir, '-work-app', 's1-resumed.jsonl'), [opus(60)]);

  const found = await claude.scan({ dirs: [dir], ...YEAR });
  assert.equal(found.files, 2);
  assert.equal(found.sessions.length, 1);
  const [session] = found.sessions;
  assert.equal(session.id, 'claude-code:s1');
  const totals = session.models['claude-opus-5-5'];
  assert.deepEqual([totals.in, totals.out, totals.cr, totals.cw5, totals.cw1, totals.turns], [100, 60, 1000, 150, 50, 1]);
  assert.deepEqual(Object.keys(session.models).sort(), ['claude-haiku-5-5', 'claude-opus-5-5']);
  near(session.cost, (100 * 4 + 60 * 20 + 1000 * 0.2 + 150 * 5 + 50 * 8 + 10 * 0.1 + 5 * 0.5) / 1e6);
  assert.deepEqual([session.turns, session.sideTurns, session.prompts, session.words], [1, 1, 1, 5]);
  assert.deepEqual(session.tells, { fix: 1, please: 1 });
  assert.deepEqual(session.tools, { Shell: 1 });
  assert.deepEqual(session.effort, { xhigh: 1 });
  assert.deepEqual(session.slash, { '/compact': 1 });
  assert.deepEqual([session.interrupts, session.compactions, session.dropped, session.toolErrors], [1, 1, 130_000, 1]);
  assert.equal(session.perm.classifier, 1);
  assert.deepEqual([session.title, session.cwd, session.branch], ['Login bug', '/work/app', 'main']);
});

test('Codex: receipts win, cached tokens come out of input, subagents fold into their parent', async (t) => {
  const dir = tmp(t);
  const day = path.join(dir, 'sessions', '2026', '06', '01');
  write(path.join(dir, 'session_index.jsonl'), [{ id: 't1', thread_name: 'Build failure' }]);
  write(path.join(day, 'rollout-2026-06-01T12-00-00-t1.jsonl'), [
    { type: 'session_meta', timestamp: at(0), payload: { id: 't1', cwd: '/work/api', originator: 'codex_cli', model_provider: 'openai', git: { branch: 'main' } } },
    { type: 'turn_context', timestamp: at(0), payload: { model: 'gpt-6.3-astra', effort: 'high' } },
    {
      type: 'response_item',
      timestamp: at(1),
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<files>a.txt</files>\n## My request for Codex:\nwhy is the build still failing' }] },
    },
    { type: 'response_item', timestamp: at(2), payload: { type: 'custom_tool_call', name: 'exec', input: 'await sh("git push --force origin main")' } },
    { type: 'response_item', timestamp: at(3), payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'rm -rf dist'] }) } },
    { type: 'token_usage_record', timestamp: at(4), payload: { response_id: 'r1', model: 'gpt-6.3-astra', usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 100, reasoning_output_tokens: 40 } } },
    { type: 'token_usage_record', timestamp: at(4), payload: { response_id: 'r1', model: 'gpt-6.3-astra', usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 100 } } },
    { type: 'event_msg', timestamp: at(4), payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 100 } } } },
    { type: 'compacted', timestamp: at(5), payload: {} },
    { type: 'event_msg', timestamp: at(6), payload: { type: 'turn_aborted' } },
  ]);
  // An older rollout: only running totals, one of them repeated.
  write(path.join(day, 'rollout-2026-06-01T13-00-00-t2.jsonl'), [
    { type: 'session_meta', timestamp: at(10), payload: { id: 't2', cwd: '/work/api' } },
    { type: 'turn_context', timestamp: at(10), payload: { model: 'gpt-5-codex' } },
    { type: 'event_msg', timestamp: at(11), payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 500, cached_input_tokens: 100, output_tokens: 50 } } } },
    { type: 'event_msg', timestamp: at(11), payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 500, cached_input_tokens: 100, output_tokens: 50 } } } },
    { type: 'event_msg', timestamp: at(12), payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 900, cached_input_tokens: 300, output_tokens: 80 } } } },
  ]);
  // A subagent's rollout.
  write(path.join(dir, 'archived_sessions', 'rollout-2026-06-01T12-30-00-t3.jsonl'), [
    { type: 'session_meta', timestamp: at(7), payload: { id: 't3', parent_thread_id: 't1', cwd: '/elsewhere' } },
    { type: 'turn_context', timestamp: at(7), payload: { model: 'gpt-5.4-mini' } },
    { type: 'response_item', timestamp: at(7), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'you are a subagent, go and look' }] } },
    { type: 'token_usage_record', timestamp: at(8), payload: { response_id: 'r3', usage: { input_tokens: 10, output_tokens: 5 } } },
  ]);

  const found = await codex.scan({ dirs: [dir], ...YEAR });
  assert.equal(found.files, 3);
  const sessions = Object.fromEntries(found.sessions.map((session) => [session.id, session]));
  assert.deepEqual(Object.keys(sessions).sort(), ['codex:t1', 'codex:t2']);

  const t1 = sessions['codex:t1'];
  const astra = t1.models['gpt-6.3-astra'];
  assert.deepEqual([astra.in, astra.cr, astra.out, astra.think, astra.turns], [200, 800, 100, 40, 1]);
  assert.deepEqual([t1.turns, t1.sideTurns, t1.prompts], [1, 1, 1]);
  assert.equal(t1.firstPrompt, 'why is the build still failing');
  assert.deepEqual(t1.tools, { Scripts: 1, Shell: 1 });
  assert.deepEqual([t1.shell.n, t1.shell.force, t1.shell.rmrf], [2, 1, 1]);
  assert.deepEqual([t1.title, t1.cwd, t1.branch], ['Build failure', '/work/api', 'main']);
  assert.deepEqual([t1.compactions, t1.interrupts], [1, 1]);
  assert.deepEqual(t1.effort, { high: 1 });
  assert.deepEqual(t1.entry, { codex_cli: 1 });
  assert.equal(t1.models['gpt-5.4-mini'].in, 10);

  const old = sessions['codex:t2'].models['gpt-5-codex'];
  assert.deepEqual([old.in, old.cr, old.out, old.turns], [600, 300, 80, 2]);
});

// --- a very small protobuf writer, for the Antigravity fixture ---
const varint = (value) => {
  const out = [];
  let rest = value;
  do {
    let byte = rest % 128;
    rest = Math.floor(rest / 128);
    if (rest) byte |= 0x80;
    out.push(byte);
  } while (rest);
  return Buffer.from(out);
};
const field = (number, value) => {
  if (typeof value === 'number') return Buffer.concat([varint(number * 8), varint(value)]);
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);
};
const message = (...fields) => Buffer.concat(fields);

test('Antigravity: the database gives the counts, the transcript gives the model its name', async (t) => {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return t.skip('this Node has no node:sqlite');
  }
  const dir = tmp(t);
  const seconds = Math.floor(new Date(2026, 5, 1, 12, 0).getTime() / 1000);
  const stamp = (offset) => message(field(1, seconds + offset));
  const usage = ({ modelId, input, output, read = 0, think = 0, response }) =>
    message(field(1, modelId), field(2, input), field(3, output), field(5, read), field(9, think), field(11, response));

  fs.mkdirSync(path.join(dir, 'conversations'), { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'conversations', 'conv1.db'));
  db.exec('create table trajectory_metadata_blob (data blob); create table steps (idx integer, metadata blob); create table gen_metadata (idx integer, data blob);');
  db.prepare('insert into trajectory_metadata_blob values (?)').run(message(field(2, stamp(0))));
  // Call one appears in a step row and a generation row; the larger output count is the final one.
  db.prepare('insert into steps values (?, ?)').run(0, message(field(8, stamp(60)), field(9, usage({ modelId: 1402, input: 1000, output: 320, read: 5000, think: 100, response: 'resp-1' }))));
  const chat = (modelId, counts, offset) => message(field(3, modelId), field(4, usage({ modelId, ...counts })), field(9, message(field(4, stamp(offset)))));
  db.prepare('insert into gen_metadata values (?, ?)').run(0, message(field(1, chat(1402, { input: 1000, output: 300, read: 5000, think: 100, response: 'resp-1' }, 60)), field(2, 0)));
  // Call two only has a placeholder model number.
  db.prepare('insert into gen_metadata values (?, ?)').run(1, message(field(1, chat(1530, { input: 200, output: 50, response: 'resp-2' }, 120)), field(2, 1)));
  db.close();

  write(path.join(dir, 'brain', 'conv1', '.system_generated', 'logs', 'transcript.jsonl'), [
    { type: 'USER_INPUT', created_at: at(0), content: 'make the landing page faster' },
    {
      type: 'PLANNER_RESPONSE',
      created_at: at(2),
      model: 'gemini-4-neon-high',
      input_tokens: 1,
      output_tokens: 1,
      tool_calls: [{ name: 'run_command', args: { CommandLine: 'rm -rf build' } }, { name: 'search_web', args: {} }],
    },
  ]);

  const found = await antigravity.scan({ dirs: [dir], ...YEAR });
  assert.equal(found.sessions.length, 1);
  const [session] = found.sessions;
  assert.equal(session.id, 'antigravity:conv1');
  const opus = session.models['claude-opus-5-5'];
  assert.deepEqual([opus.in, opus.out, opus.cr, opus.think, opus.turns], [1000, 320, 5000, 100, 1]);
  const neon = session.models['gemini-4-neon'];
  assert.deepEqual([neon.in, neon.out, neon.turns], [200, 50, 1]);
  assert.deepEqual([session.turns, session.prompts], [2, 1]);
  assert.deepEqual(session.tools, { Shell: 1, Web: 1 });
  assert.equal(session.shell.rmrf, 1);
});

test('scanAll reports where it looked, and one broken source does not stop the rest', async () => {
  const broken = { id: 'broken', name: 'Broken', verified: false, roots: () => ['/nowhere'], scan: async () => Promise.reject(new Error('boom')) };
  const fine = {
    id: 'fine',
    name: 'Fine',
    verified: true,
    roots: () => ['/somewhere'],
    scan: async () => ({ sessions: [{ id: 'fine:1' }], files: 3, bytes: 10 }),
  };
  const seen = [];
  const found = await scanAll({ ...YEAR, readers: [broken, fine], onProgress: (progress) => seen.push(progress.name) });
  assert.deepEqual(found.sessions, [{ id: 'fine:1' }]);
  assert.equal(found.sources.find((source) => source.id === 'broken').error, 'boom');
  assert.deepEqual(
    found.sources.find((source) => source.id === 'fine'),
    { id: 'fine', name: 'Fine', verified: true, dirs: ['/somewhere'], files: 3, bytes: 10, sessions: 1 },
  );
  assert.ok(seen.includes('Fine'));
});
