// Codex (CLI and desktop app): ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl,
// plus archived_sessions/. Checked against real rollouts.

import fs from 'node:fs';
import path from 'node:path';
import { envDirs, existing, home, parse, readLines, walk } from '../fsutil.mjs';
import { addTurn, bump, finish, humanText, inRange, newSession, recordPrompt, recordTool, touch } from '../session.mjs';

const REQUEST_MARKER = '## My request for Codex:';
const USAGE_FIELDS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens'];

function roots() {
  const dirs = envDirs('CODEX_HOME');
  if (!dirs.length) dirs.push(path.join(home(), '.codex'));
  return existing(dirs);
}

/** Thread names the app keeps beside the rollouts. */
function threadNames(dir) {
  const names = new Map();
  try {
    for (const line of fs.readFileSync(path.join(dir, 'session_index.jsonl'), 'utf8').split('\n')) {
      const row = parse(line);
      if (row?.id && row.thread_name) names.set(row.id, String(row.thread_name).slice(0, 120));
    }
  } catch {
    /* no index: sessions keep their first prompt as a name */
  }
  return names;
}

/** Codex counts cached tokens inside input, and reasoning inside output. */
function split(usage) {
  const input = usage.input_tokens || 0;
  const out = usage.output_tokens || 0;
  const cr = Math.min(usage.cached_input_tokens || 0, input);
  const cw = Math.min(usage.cache_write_input_tokens || 0, input - cr);
  return { in: input - cr - cw, out, cr, cw, think: Math.min(usage.reasoning_output_tokens || 0, out) };
}

const total = (usage) => USAGE_FIELDS.reduce((sum, field) => sum + (usage?.[field] || 0), 0);

/**
 * Older rollouts only carry running totals. Returns what one token_count
 * event added: its own delta when present, else the growth of the total.
 */
function countDelta(info, state) {
  if (!info) return null;
  const running = info.total_token_usage;
  const sum = running ? total(running) : null;
  if (sum !== null && state.sum !== null && sum <= state.sum) return null; // same totals reported again
  let delta = null;
  if (total(info.last_token_usage) > 0) delta = info.last_token_usage;
  else if (running) {
    delta = {};
    for (const field of USAGE_FIELDS) delta[field] = Math.max(0, (running[field] || 0) - (state.prev?.[field] || 0));
  }
  if (running) {
    state.prev = running;
    state.sum = sum;
  }
  return delta && total(delta) > 0 ? delta : null;
}

async function scan({ dirs = roots(), from = -Infinity, to = Infinity, onProgress = () => {} } = {}) {
  const isRollout = (name) => name.endsWith('.jsonl');
  const files = [];
  const names = new Map();
  for (const dir of dirs) {
    for (const [id, name] of threadNames(dir)) names.set(id, name);
    files.push(...walk(path.join(dir, 'sessions'), isRollout), ...walk(path.join(dir, 'archived_sessions'), isRollout));
  }
  const context = { sessions: new Map(), responses: new Set(), names, from, to };
  let bytes = 0;
  for (let index = 0; index < files.length; index++) {
    onProgress(index, files.length);
    bytes += files[index].size;
    try {
      await scanFile(files[index].file, context);
    } catch {
      /* one unreadable rollout should not sink the rest */
    }
  }
  return { sessions: [...context.sessions.values()].filter(finish), files: files.length, bytes };
}

async function scanFile(file, { sessions, responses, names, from, to }) {
  const fallbackId = path.basename(file, '.jsonl').match(/[0-9a-f]{8}-[0-9a-f-]{27}$/)?.[0] || path.basename(file, '.jsonl');
  const sessionFor = (id) => {
    let session = sessions.get(id);
    if (!session) {
      sessions.set(id, (session = newSession('codex', id)));
      if (names.has(id)) session.title = names.get(id);
    }
    return session;
  };

  let session = null;
  let model = '';
  let effort = '';
  let provider = 'openai';
  let side = false; // a subagent's rollout: its turns count, its "prompts" are not the person's
  let sawReceipts = false;
  const receipts = []; // token_usage_record: one per response, carries its own model
  const counts = []; // token_count deltas, for rollouts written before receipts existed
  const running = { prev: null, sum: null };

  for await (const line of readLines(file)) {
    const record = parse(line);
    if (!record) continue;
    const payload = record.payload || {};

    if (record.type === 'session_meta') {
      side = Boolean(payload.parent_thread_id) || (typeof payload.source === 'object' && payload.source !== null);
      session = sessionFor(payload.parent_thread_id || payload.id || payload.session_id || fallbackId);
      if (!side) {
        if (payload.cwd && !session.cwd) session.cwd = payload.cwd;
        if (payload.git?.branch && !session.branch) session.branch = String(payload.git.branch);
        if (payload.originator) bump(session.entry, String(payload.originator));
      }
      if (payload.model_provider) provider = String(payload.model_provider);
      continue;
    }
    session ||= sessionFor(fallbackId);

    if (record.type === 'turn_context') {
      if (payload.model) model = payload.model;
      if (payload.effort) effort = String(payload.effort);
      if (!side && !session.cwd && payload.cwd) session.cwd = payload.cwd;
      continue;
    }

    const ts = Date.parse(record.timestamp);
    const live = inRange(ts, from, to);

    if (record.type === 'token_usage_record') {
      sawReceipts = true;
      if (!live || !payload.usage || responses.has(payload.response_id)) continue;
      if (payload.response_id) responses.add(payload.response_id);
      receipts.push({ ts, model: payload.model || model, usage: payload.usage, effort });
      continue;
    }
    if (record.type === 'event_msg' && payload.type === 'token_count') {
      const delta = countDelta(payload.info, running);
      if (live && delta) counts.push({ ts, model, usage: delta, effort });
      continue;
    }
    if (!live) continue;

    if (record.type === 'compacted') session.compactions++;
    else if (record.type === 'event_msg' && payload.type === 'turn_aborted') session.interrupts++;
    else if (record.type === 'response_item') {
      touch(session, ts, !side);
      if (payload.type === 'function_call') recordTool(session, payload.name, parse(payload.arguments) ?? payload.arguments);
      else if (payload.type === 'custom_tool_call') recordTool(session, payload.name, payload.input);
      else if (payload.type === 'local_shell_call') recordTool(session, 'local_shell', payload.action);
      else if (payload.type === 'message' && payload.role === 'user' && !side) readUser(payload, session, ts);
    }
  }

  if (!session) return;
  for (const turn of sawReceipts ? receipts : counts) {
    addTurn(session, { ts: turn.ts, model: turn.model || 'unknown', provider, usage: split(turn.usage), side });
    if (turn.effort) bump(session.effort, turn.effort);
  }
}

function readUser(payload, session, ts) {
  let raw = '';
  for (const part of Array.isArray(payload.content) ? payload.content : []) {
    if (part?.type === 'input_text' && typeof part.text === 'string') raw += (raw ? '\n' : '') + part.text;
  }
  if (!raw || raw.trimStart().startsWith('[Request interrupted')) return;
  // Attached files are listed first; what the person typed comes after the marker.
  const marker = raw.lastIndexOf(REQUEST_MARKER);
  const text = humanText(marker >= 0 ? raw.slice(marker + REQUEST_MARKER.length) : raw);
  if (text) recordPrompt(session, ts, text);
}

export default { id: 'codex', name: 'Codex', verified: true, roots, scan };
