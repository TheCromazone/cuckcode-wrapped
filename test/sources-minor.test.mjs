// Readers built from published format notes: each gets a tiny fixture in a
// temp folder and is checked for token arithmetic, dedup rules and harness id.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import amp from '../src/sources/amp.mjs';
import cline from '../src/sources/cline.mjs';
import copilot from '../src/sources/copilot.mjs';
import gemini from '../src/sources/gemini.mjs';
import goose from '../src/sources/goose.mjs';
import opencode from '../src/sources/opencode.mjs';
import pi from '../src/sources/pi.mjs';
import qwen from '../src/sources/qwen.mjs';

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckcode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};
const jsonl = (records) => records.map((record) => (typeof record === 'string' ? record : JSON.stringify(record))).join('\n') + '\n';
const byId = (sessions) => Object.fromEntries(sessions.map((session) => [session.id, session]));
const sqlite = async () => {
  try {
    return (await import('node:sqlite')).DatabaseSync;
  } catch {
    return null;
  }
};

test('gemini: cached and tool tokens, replacement by id, $set union, whole-document sessions', async (t) => {
  const dir = tmp(t);
  const reply = (id, tokens, extra = {}) => ({ id, timestamp: '2026-05-17T11:07:32.000Z', type: 'gemini', model: 'gemini-3-flash-preview', tokens, ...extra });
  write(
    path.join(dir, 'my-project', 'chats', 'session-2026-05-17T11-00-abc.jsonl'),
    jsonl([
      { sessionId: 's1', projectHash: 'h', startTime: '2026-05-17T11:00:00.000Z' },
      { id: 'u1', timestamp: '2026-05-17T11:07:00.000Z', type: 'user', content: [{ text: 'fix the build please' }] },
      reply('m1', { input: 10, output: 1, cached: 0, thoughts: 0, tool: 0, total: 11 }),
      reply('m1', { input: 15327, output: 23, cached: 11526, thoughts: 919, tool: 7, total: 16276 }, { toolCalls: [{ id: 't1', name: 'run_shell_command', args: { command: 'npm test' } }] }),
      { $rewindTo: 'm1' },
      { $set: { summary: 'Build fix', messages: [reply('m0', { input: 100, output: 10, cached: 0, thoughts: 0, tool: 0, total: 110 })] } },
      'not json',
    ]),
  );
  write(path.join(dir, 'my-project', 'chats', 'session-old.json'), {
    sessionId: 's2',
    startTime: '2026-04-01T09:00:00.000Z',
    messages: [{ id: 'x1', type: 'gemini', model: 'gemini-2.5-pro', tokens: { input: 50, output: 5, cached: 20, thoughts: 0, tool: 0, total: 99 } }],
  });
  write(path.join(dir, 'my-project', 'logs.json'), [{ sessionId: 's1', type: 'user' }]);

  const { sessions, files } = await gemini.scan({ dirs: [dir] });
  const { 'gemini-cli:s1': s1, 'gemini-cli:s2': s2 } = byId(sessions);
  assert.equal(files, 3);
  assert.equal(sessions.length, 2);
  assert.equal(s1.harness, 'gemini-cli');
  assert.equal(s1.project, 'my-project');
  assert.equal(s1.title, 'Build fix');
  assert.equal(s1.turns, 2);
  assert.equal(s1.prompts, 1);
  assert.equal(s1.tools.Shell, 1);
  const flash = s1.models['gemini-3-flash-preview'];
  assert.deepEqual([flash.in, flash.cr, flash.out, flash.think], [3808 + 100, 11526, 942 + 10, 919]);
  // The total does not confirm that input includes the cache, so input is left alone.
  assert.deepEqual([s2.models['gemini-2.5-pro'].in, s2.models['gemini-2.5-pro'].cr], [50, 20]);
  assert.equal(s2.first, Date.parse('2026-04-01T09:00:00.000Z'));

  const later = await gemini.scan({ dirs: [dir], from: Date.parse('2026-05-01T00:00:00Z') });
  assert.deepEqual(later.sessions.map((session) => session.id), ['gemini-cli:s1']);
});

test('opencode: database wins over files, mirrored Claude rows dropped, forks and counters', async (t) => {
  const Database = await sqlite();
  if (!Database) return t.skip('node:sqlite is not available');
  const dir = tmp(t);
  const message = (extra) => JSON.stringify({ role: 'assistant', providerID: 'anthropic', modelID: 'claude-sonnet-4-20250514', time: { created: 1767312000000 }, ...extra });
  const tokens = { input: 100, output: 50, reasoning: 0, cache: { read: 10, write: 20 } };
  const db = new Database(path.join(dir, 'opencode.db'));
  db.exec(`
    create table session (id text primary key, directory text, title text);
    create table message (id text primary key, session_id text, time_created integer, data text);
    create table part (id text primary key, message_id text, session_id text, data text);
    create table session_v2 (id text primary key, directory text, title text, cost real, tokens_input integer, tokens_output integer,
      tokens_reasoning integer, tokens_cache_read integer, tokens_cache_write integer, model text, fork_session_id text, fork_boundary text, time_created integer);
    create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, data text);
  `);
  db.prepare('insert into session values (?, ?, ?)').run('ses_1', '/work/app', 'Ship it');
  const addMessage = db.prepare('insert into message values (?, ?, ?, ?)');
  addMessage.run('msg_1', 'ses_1', 1767312000000, message({ tokens, cost: 0.02 }));
  addMessage.run('msg_2', 'ses_1', 1767312001000, message({ providerID: 'claude-agent', tokens }));
  addMessage.run('msg_u', 'ses_1', 1767311999000, JSON.stringify({ role: 'user', time: { created: 1767311999000 } }));
  addMessage.run('msg_m', 'ses_mirror', 1767312000000, message({ providerID: 'claude-agent', tokens }));
  addMessage.run('msg_mu', 'ses_mirror', 1767311999000, JSON.stringify({ role: 'user', time: { created: 1767311999000 } }));
  const addPart = db.prepare('insert into part values (?, ?, ?, ?)');
  addPart.run('p1', 'msg_u', 'ses_1', JSON.stringify({ type: 'text', text: 'why is it still broken' }));
  addPart.run('p2', 'msg_1', 'ses_1', JSON.stringify({ type: 'tool', tool: 'bash', state: { input: { command: 'rm -rf dist' } } }));

  const addSession = db.prepare('insert into session_v2 values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  addSession.run('parent', '/work/v2', 'Parent', 0, 0, 0, 0, 0, 0, null, null, null, 1767312000000);
  addSession.run('fork', '/work/v2', 'Fork', 0, 999, 999, 0, 0, 0, null, 'parent', JSON.stringify({ type: 'through', messageID: 'pm2' }), 1767312000000);
  addSession.run('lonely', '/work/solo', 'Lonely', 0.5, 500, 40, 10, 30, 0, JSON.stringify({ id: 'gpt-5', providerID: 'openai' }), null, null, 1767312000000);
  const addRow = db.prepare('insert into session_message values (?, ?, ?, ?, ?, ?)');
  const v2 = (output, extra = {}) => JSON.stringify({ model: { id: 'gpt-5', providerID: 'openai' }, tokens: { input: 1, output, reasoning: 2, cache: { read: 0, write: 0 } }, ...extra });
  addRow.run('pm1', 'parent', 'assistant', 1, 1767312000000, v2(10));
  addRow.run('pm2', 'parent', 'assistant', 2, 1767312001000, v2(20));
  addRow.run('fm1', 'fork', 'assistant', 1, 1767312000000, v2(10));
  addRow.run('fm2', 'fork', 'assistant', 2, 1767312001000, v2(20));
  addRow.run('fm3', 'fork', 'assistant', 3, 1767312002000, v2(30));
  addRow.run('fc1', 'fork', 'compaction', 4, 1767312003000, v2(40, { status: 'running' }));
  db.close();

  const loose = { id: 'msg_1', sessionID: 'ses_1', providerID: 'anthropic', modelID: 'claude-sonnet-4-20250514', time: { created: 1767312000000 }, tokens, cost: 0.02 };
  write(path.join(dir, 'storage', 'message', 'ses_1', 'msg_1.json'), loose);
  write(path.join(dir, 'storage', 'message', 'ses_2', 'msg_9.json'), {
    ...loose,
    id: 'msg_9',
    sessionID: 'ses_2',
    path: { cwd: '/work/old' },
    tokens: { input: 5, output: 3, reasoning: 7, cache: { read: 0, write: 0 } },
  });

  const { sessions } = await opencode.scan({ dirs: [dir] });
  const found = byId(sessions);
  assert.deepEqual(Object.keys(found).sort(), ['opencode:fork', 'opencode:lonely', 'opencode:parent', 'opencode:ses_1', 'opencode:ses_2']);
  const s1 = found['opencode:ses_1'];
  const sonnet = s1.models['claude-sonnet-4-20250514'];
  assert.deepEqual([s1.turns, sonnet.in, sonnet.out, sonnet.cr, sonnet.cw5], [1, 100, 50, 10, 20]);
  assert.deepEqual([s1.cwd, s1.title, s1.prompts, s1.tells.broken, s1.shell.rmrf], ['/work/app', 'Ship it', 1, 1, 1]);
  const old = found['opencode:ses_2'].models['claude-sonnet-4-20250514'];
  assert.deepEqual([old.in, old.out, old.think, found['opencode:ses_2'].cwd], [5, 10, 7, '/work/old']);
  assert.equal(found['opencode:parent'].turns, 2);
  assert.deepEqual([found['opencode:fork'].turns, found['opencode:fork'].models['gpt-5'].out], [1, 32]);
  const lonely = found['opencode:lonely'].models['gpt-5'];
  assert.deepEqual([lonely.in, lonely.out, lonely.think, lonely.cr, lonely.p], [500, 50, 10, 30, 'openai']);
});

test('pi: usage carriers, fork copies counted once, subagent artifacts skipped', async (t) => {
  const dir = tmp(t);
  const assistant = (id, timestamp, usage) => ({ type: 'message', id, parentId: 'u1', timestamp, message: { role: 'assistant', model: 'claude-sonnet-4', usage } });
  const first = assistant('a1', '2026-01-02T00:00:00.000Z', { input: 1000, output: 200, cacheRead: 50, cacheWrite: 10, totalTokens: 1260, cost: { total: 0.004 } });
  first.message.content = [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'git push --force' } }];
  write(
    path.join(dir, 'project-a', '2026-01-02T00-00-00_session-a.jsonl'),
    jsonl([
      { type: 'title', v: 1, title: 'Tidy up' },
      { type: 'session', version: 3, id: 'session-a', timestamp: '2026-01-01T23:59:00.000Z', cwd: '/work' },
      { type: 'message', id: 'u1', parentId: null, timestamp: '2026-01-01T23:59:30.000Z', message: { role: 'user', content: [{ type: 'text', text: 'just fix it' }] } },
      first,
      { type: 'model_usage', id: 'm1', timestamp: '2026-01-02T00:00:01.000Z', provider: 'openai', model: 'gpt-5-mini', usage: { input: 20, output: 2, cost: { total: 0.25 } } },
      { type: 'compaction', id: 'c1', timestamp: '2026-01-02T00:00:02.000Z', usage: { input: 300, output: 30 } },
    ]),
  );
  write(
    path.join(dir, 'project-a', '2026-01-03T00-00-00_session-b.jsonl'),
    jsonl([
      { type: 'session', version: 3, id: 'session-b', timestamp: '2026-01-03T00:00:00.000Z', parentSession: 'session-a' },
      first,
      assistant('a2', '2026-01-03T00:00:05.000Z', { input: 7, output: 3 }),
    ]),
  );
  write(path.join(dir, 'project-a', 'subagent-artifacts', 'x_session-z.jsonl'), jsonl([assistant('z1', '2026-01-02T00:00:00.000Z', { input: 9, output: 9 })]));

  const { sessions } = await pi.scan({ dirs: [dir] });
  const { 'pi:session-a': a, 'pi:session-b': b } = byId(sessions);
  assert.equal(sessions.length, 2);
  assert.deepEqual([a.harness, a.cwd, a.title, a.project], ['pi', '/work', 'Tidy up', 'project-a']);
  assert.deepEqual([a.turns, a.sideTurns, a.prompts, a.compactions, a.shell.force], [1, 2, 1, 1, 1]);
  const sonnet = a.models['claude-sonnet-4'];
  assert.deepEqual([sonnet.in, sonnet.out, sonnet.cr, sonnet.cw5], [1000 + 300, 200 + 30, 50, 10]);
  assert.deepEqual([a.models['gpt-5-mini'].in, a.models['gpt-5-mini'].p], [20, 'openai']);
  assert.deepEqual([b.turns, b.models['claude-sonnet-4'].in], [1, 7]);
});

test('qwen: cached prompt tokens, thoughts outside candidates, archive copies counted once', async (t) => {
  const dir = tmp(t);
  const record = {
    type: 'assistant',
    timestamp: '2026-03-01T10:00:00.000Z',
    sessionId: 'q1',
    model: 'qwen3-coder-plus',
    cwd: '/work/q',
    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 50, thoughtsTokenCount: 20, cachedContentTokenCount: 400, totalTokenCount: 1070 },
  };
  const inside = { ...record, timestamp: '2026-03-01T10:01:00.000Z', usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 20, totalTokenCount: 150 } };
  const prompt = { type: 'user', timestamp: '2026-03-01T09:59:00.000Z', sessionId: 'q1', uuid: 'u1', message: { parts: [{ text: 'please make it work again' }] } };
  write(path.join(dir, 'proj', 'chats', 'a.jsonl'), jsonl([prompt, record, inside]));
  write(path.join(dir, 'proj', 'chats', 'archive', 'a.jsonl'), jsonl([prompt, record]));
  write(path.join(dir, 'proj', 'chats', 'b.jsonl'), jsonl([{ ...record, sessionId: undefined, timestamp: '2026-03-02T10:00:00.000Z' }]));
  write(path.join(dir, 'proj', 'notes.jsonl'), jsonl([record]));

  const { sessions, files } = await qwen.scan({ dirs: [dir] });
  const { 'qwen-code:q1': q1, 'qwen-code:proj-b': fallback } = byId(sessions);
  assert.equal(files, 3);
  assert.deepEqual([q1.harness, q1.cwd, q1.project, q1.turns, q1.prompts], ['qwen-code', '/work/q', 'proj', 2, 1]);
  const model = q1.models['qwen3-coder-plus'];
  assert.deepEqual([model.in, model.cr, model.out, model.think], [600 + 100, 400, 70 + 50, 20 + 20]);
  assert.equal(fallback.turns, 1);
});

test('copilot: receipts by session and sequence, snapshot differences when there are none', async (t) => {
  const dir = tmp(t);
  const receipt = (sequence, timestamp, usage) => ({
    type: 'session.usage_record',
    timestamp,
    data: { usage: { ...usage, accounting: { sourceSessionId: 'session-receipts', sequence }, copilotUsage: { totalNanoAiu: 2e9 } } },
  });
  const receipts = jsonl([
    { type: 'session.start', timestamp: '2026-02-05T08:59:00.000Z', data: { sessionId: 'session-receipts', context: { cwd: '/work/c' } } },
    { type: 'user.message', id: 'ev-1', timestamp: '2026-02-05T08:59:30.000Z', data: { content: 'why is this so slow' } },
    { type: 'tool.execution_start', id: 'ev-2', timestamp: '2026-02-05T08:59:40.000Z', data: { toolName: 'bash', arguments: { command: 'sudo rm -rf /tmp/x' } } },
    receipt(1, '2026-02-05T09:00:00.000Z', { model: 'claude-sonnet-4.6', inputTokens: 1200, outputTokens: 80, cacheReadTokens: 1000, cacheWriteTokens: 100, reasoningTokens: 20 }),
    receipt(2, '2026-02-05T09:05:00.000Z', { model: 'gpt-5.4', inputTokens: 300, outputTokens: 40, cacheReadTokens: 200, cacheWriteTokens: 0 }),
    receipt(3, '2026-02-06T10:00:00.000Z', { model: 'claude-sonnet-4.6-1m', interactionType: 'conversation-subagent', inputTokens: 500, outputTokens: 60, cacheReadTokens: 400, cacheWriteTokens: 50 }),
    { type: 'session.shutdown', timestamp: '2026-02-06T10:00:02.000Z', data: { modelMetrics: { 'gpt-5.4': { usage: { inputTokens: 9999, outputTokens: 9999 }, requests: { count: 9 } } } } },
  ]);
  write(path.join(dir, 'session-receipts', 'events.jsonl'), receipts);
  write(path.join(dir, 'session-copy', 'events.jsonl'), receipts);
  const metrics = (usage, requests) => ({ modelMetrics: { 'claude-opus-4.6-1m': { usage, requests: { count: requests } } } });
  write(
    path.join(dir, 'session-a', 'events.jsonl'),
    jsonl([
      'not json',
      { type: 'session.start', timestamp: '2026-01-02T01:19:00.000Z', data: { prompt: 'make the tests pass' } },
      { type: 'session.shutdown', timestamp: '2026-01-02T01:20:00.000Z', data: metrics({ inputTokens: 100, outputTokens: 50, cacheReadTokens: 10, cacheWriteTokens: 20, reasoningTokens: 5 }, 1) },
      { type: 'session.shutdown', timestamp: '2026-01-03T01:20:00.000Z', data: metrics({ inputTokens: 200, outputTokens: 80, cacheReadTokens: 20, cacheWriteTokens: 30, reasoningTokens: 10 }, 3) },
    ]),
  );

  const { sessions } = await copilot.scan({ dirs: [dir] });
  const { 'copilot-cli:session-receipts': exact, 'copilot-cli:session-a': summed } = byId(sessions);
  assert.equal(sessions.length, 2);
  assert.deepEqual([exact.cwd, exact.turns, exact.sideTurns, exact.prompts, exact.shell.sudo, exact.shell.rmrf], ['/work/c', 2, 1, 1, 1, 1]);
  const sonnet = exact.models['claude-sonnet-4.6'];
  assert.deepEqual([sonnet.turns, sonnet.in, sonnet.out, sonnet.cr, sonnet.cw5, sonnet.think], [2, 100 + 50, 80 + 60, 1000 + 400, 100 + 50, 20]);
  assert.deepEqual([exact.models['gpt-5.4'].in, exact.models['gpt-5.4'].cr], [100, 200]);
  const opus = summed.models['claude-opus-4.6'];
  assert.deepEqual([summed.turns, summed.prompts, opus.turns, opus.in, opus.out, opus.cr, opus.cw5, opus.think], [3, 1, 3, 150, 80, 20, 30, 10]);
});

test('amp: the ledger wins when a thread has one, message usage otherwise', async (t) => {
  const dir = tmp(t);
  write(path.join(dir, 'T-windows.json'), {
    env: { initial: { trees: [{ uri: 'file:///c%3A/work/app' }] } },
    messages: [{ role: 'user', content: 'hello', timestamp: '2026-01-30T10:00:00.000Z' }],
  });
  write(path.join(dir, 'T-ledger.json'), {
    id: 'T-ledger',
    title: 'Refactor billing',
    created: 1769815800000,
    env: { initial: { trees: [{ uri: 'file:///work/my%20app' }] } },
    usageLedger: {
      events: [
        { id: 'e1', timestamp: '2026-01-30T23:30:00.000Z', model: 'claude-sonnet-4-20250514', tokens: { input: 1200, output: 340 }, toMessageId: 1, credits: 1.25 },
        { id: 'e2', timestamp: '2026-01-31T10:00:00+09:00', model: 'gpt-5', tokens: { total: 1500 }, toMessageId: 2 },
      ],
    },
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'quick question, why again' }] },
      { role: 'assistant', messageId: 1, usage: { cacheCreationInputTokens: 500, cacheReadInputTokens: 7000, inputTokens: 99999 }, content: [{ type: 'tool_use', name: 'Read', input: { path: 'a.ts' } }] },
      { role: 'assistant', messageId: 2, usage: { cacheReadInputTokens: 12000 } },
    ],
  });
  write(path.join(dir, 'T-messages.json'), {
    id: 'T-messages',
    messages: [
      { role: 'assistant', messageId: 10, timestamp: '2026-01-31T11:42:10.652Z', model: 'gpt-5', usage: { inputTokens: 10, outputTokens: 178, cacheCreationInputTokens: 986, cacheReadInputTokens: 11372, credits: 0.75 } },
      { role: 'assistant', messageId: 'm11', usage: { model: 'claude-haiku-4-5-20251001', totalTokens: 345, timestamp: '2026-02-01T23:59:59Z' } },
      { role: 'assistant', messageId: 12, usage: { model: 'gpt-5', inputTokens: 5 } },
    ],
  });

  const { sessions } = await amp.scan({ dirs: [dir] });
  const { 'amp:T-ledger': ledger, 'amp:T-messages': plain, 'amp:T-windows': windows } = byId(sessions);
  assert.equal(windows.cwd, 'c:\\work\\app');
  assert.deepEqual([ledger.harness, ledger.cwd, ledger.title, ledger.turns, ledger.prompts, ledger.tools.Read], ['amp', '/work/my app', 'Refactor billing', 2, 1, 1]);
  const sonnet = ledger.models['claude-sonnet-4-20250514'];
  assert.deepEqual([sonnet.in, sonnet.out, sonnet.cr, sonnet.cw5], [1200, 340, 7000, 500]);
  assert.deepEqual([ledger.models['gpt-5'].in, ledger.models['gpt-5'].cr], [1500, 12000]);
  assert.equal(plain.turns, 2);
  assert.deepEqual([plain.models['gpt-5'].in, plain.models['gpt-5'].out, plain.models['gpt-5'].cr, plain.models['gpt-5'].cw5], [10, 178, 11372, 986]);
  assert.equal(plain.models['claude-haiku-4-5-20251001'].in, 345);
});

test('goose: accumulated counters are preferred, every date format is read', async (t) => {
  const Database = await sqlite();
  if (!Database) return t.skip('node:sqlite is not available');
  const dir = tmp(t);
  const db = new Database(path.join(dir, 'sessions.db'));
  db.exec(`
    create table sessions (id text primary key, name text, working_dir text, model_config_json text, provider_name text, created_at text,
      total_tokens integer, input_tokens integer, output_tokens integer,
      accumulated_total_tokens integer, accumulated_input_tokens integer, accumulated_output_tokens integer);
    create table messages (id integer primary key, session_id text, role text, content_json text, created_timestamp integer);
  `);
  const add = db.prepare('insert into sessions values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  add.run('g1', 'Big one', '/work/g', '{"model_name":"gemini-2.5-pro"}', null, '2026-05-19 00:00:00', 100, 90, 10, 5000000, 4900000, 100000);
  add.run('g2', null, null, '{"model_name":"qwen2.5-coder:32b"}', 'ollama', '2026-11-17T10:00:00Z', 130, 100, 0, null, null, null);
  add.run('g3', null, null, 'not json', null, '1767312000', 0, 0, 0, 0, 0, 0);
  const sent = db.prepare('insert into messages (session_id, role, content_json, created_timestamp) values (?, ?, ?, ?)');
  sent.run('g1', 'user', '[{"type":"text","text":"hello"}]', 1779148800);
  sent.run('g1', 'user', '[{"type":"toolResponse"}]', 1779148801);
  db.close();

  const { sessions, files } = await goose.scan({ dirs: [dir, path.join(dir, 'missing')] });
  const { 'goose:g1': g1, 'goose:g2': g2 } = byId(sessions);
  assert.equal(files, 1);
  assert.equal(sessions.length, 2);
  assert.deepEqual([g1.harness, g1.cwd, g1.title, g1.turns, g1.prompts], ['goose', '/work/g', 'Big one', 1, 1]);
  assert.deepEqual([g1.models['gemini-2.5-pro'].in, g1.models['gemini-2.5-pro'].out], [4900000, 100000]);
  assert.equal(g1.first, Date.parse('2026-05-19T00:00:00Z'));
  assert.deepEqual([g2.models['qwen2.5-coder:32b'].in, g2.models['qwen2.5-coder:32b'].p, g2.cost], [130, 'ollama', 0]);
});

test('cline: finished requests only, CLI cache subtraction, forks keep their own harness id', async (t) => {
  const dir = tmp(t);
  const request = (ts, text, extra = {}) => ({ ts, type: 'say', say: 'api_req_started', text: JSON.stringify(text), ...extra });
  const sonnet = { modelId: 'claude-sonnet-4-20250514', providerId: 'anthropic' };
  const task = [
    { ts: 1790855990000, type: 'say', say: 'task', text: 'fix the login page' },
    request(1790856000000, { tokensIn: 100, tokensOut: 20, cacheReads: 5, cacheWrites: 10, cost: 0.001 }, { modelInfo: sonnet }),
    request(1793491140000, { tokensIn: 200, tokensOut: 40, cacheReads: 20, cacheWrites: 30, cost: 0.002 }),
    request(1793491170000, { request: 'waiting for response' }),
    request(1793491200000, { tokensIn: 500, tokensOut: 50, cacheReads: 10, cacheWrites: 10 }, { partial: true, modelInfo: sonnet }),
    request(1793491230000, { tokensIn: 500, tokensOut: 50, cacheReads: 10, cacheWrites: 10 }, { modelInfo: { modelId: 'UNKNOWN' } }),
    { ts: 1793491560000, type: 'say', say: 'subagent_usage', modelInfo: sonnet, text: '{"tokensIn":25,"tokensOut":10}' },
    { ts: 1793491620000, type: 'say', say: 'deleted_api_reqs', modelInfo: sonnet, text: '{"tokensIn":15,"tokensOut":5}' },
    { ts: 1793491630000, type: 'ask', ask: 'command', text: 'git reset --hard HEAD~1' },
  ];
  write(path.join(dir, 'tasks', 'task-a', 'ui_messages.json'), task);
  write(path.join(dir, 'tasks', 'task-a', 'task_metadata.json'), { model_usage: [{ ts: 1790726400000, model_id: 'claude-opus-4-20250514', model_provider_id: 'anthropic' }] });
  const reply = (id, metrics, model = 'claude-sonnet-4-20250514') => ({ role: 'assistant', ts: 1793491260000, id, modelInfo: { id: model, provider: 'anthropic' }, metrics });
  write(path.join(dir, 'sessions', 'session-a', 'session-a.messages.json'), {
    version: 1,
    sessionId: 'session-a',
    messages: [
      { role: 'user', timestamp: '2026-11-01T00:00:00Z', content: 'hello there' },
      reply('assistant-1', { inputTokens: 100, outputTokens: 15, cacheReadTokens: 25, cacheWriteTokens: 10, cost: 0 }),
      reply('assistant-1', { inputTokens: 100, outputTokens: 15, cacheReadTokens: 25, cacheWriteTokens: 10, cost: 0 }),
      reply('unknown-model', { inputTokens: 10, outputTokens: 2 }, 'unknown'),
      reply('cache-exceeds-input', { inputTokens: 5, outputTokens: 2, cacheReadTokens: 4, cacheWriteTokens: 2 }),
      reply('zero-placeholder', { inputTokens: 0, outputTokens: 0, cost: 0.5 }),
    ],
  });
  const roo = path.join(dir, 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline');
  write(path.join(roo, 'tasks', 'task-r', 'ui_messages.json'), [request(1790856000000, { tokensIn: 8, tokensOut: 4, cacheReads: 0, cacheWrites: 0 }, { modelInfo: { modelId: 'vendor/legacy-model' } })]);

  const { sessions } = await cline.scan({ dirs: [dir, roo] });
  const { 'cline:task-a': a, 'cline:session-a': cli, 'roo-code:task-r': r } = byId(sessions);
  assert.equal(sessions.length, 3);
  assert.deepEqual([a.harness, a.turns, a.prompts, a.shell.reset], ['cline', 2, 1, 1]);
  const first = a.models['claude-sonnet-4-20250514'];
  assert.deepEqual([first.in, first.out, first.cr, first.cw5], [100, 20, 5, 10]);
  assert.equal(a.models['claude-opus-4-20250514'].in, 200);
  const transcript = cli.models['claude-sonnet-4-20250514'];
  assert.deepEqual([cli.turns, cli.prompts, transcript.in, transcript.out, transcript.cr, transcript.cw5], [1, 1, 65, 15, 25, 10]);
  assert.deepEqual([r.harness, r.models['vendor/legacy-model'].in], ['roo-code', 8]);
});
