// Antigravity: ~/.gemini/antigravity/conversations/<id>.db holds token counts
// as protobuf blobs inside SQLite; brain/<id>/.system_generated/logs/transcript.jsonl
// holds prompts and tool calls as JSON. Checked against real conversations.
// Field numbers follow the notes in ccusage's Antigravity adapter.

import fs from 'node:fs';
import path from 'node:path';
import { envDirs, existing, home, openSqlite, parse, readLines, rows, tables, walk } from '../fsutil.mjs';
import { addTurn, finish, humanText, inRange, newSession, recordPrompt, recordTool, touch } from '../session.mjs';

const MODEL_IDS = {
  246: 'gemini-2.5-pro',
  312: 'gemini-2.5-flash',
  313: 'gemini-2.5-flash',
  329: 'gemini-2.5-flash',
  330: 'gemini-2.5-flash-lite',
  281: 'claude-sonnet-4',
  282: 'claude-sonnet-4',
  290: 'claude-opus-4',
  291: 'claude-opus-4',
  333: 'claude-sonnet-4-5',
  334: 'claude-sonnet-4-5',
  340: 'claude-haiku-4-5',
  341: 'claude-haiku-4-5',
  342: 'gpt-oss-120b',
};
// Ids of 1000 and up are placeholders; these are the ones with known names.
const PLACEHOLDERS = {
  16: 'gemini-3.1-pro',
  18: 'gemini-3-flash-preview',
  20: 'gemini-3.5-flash',
  26: 'claude-opus-4-6',
  35: 'claude-sonnet-4-6',
  36: 'gemini-3.1-pro',
  37: 'gemini-3.1-pro',
  47: 'gemini-3-flash-preview',
  50: 'gemini-3.1-flash-lite',
  71: 'gemini-3.6-flash',
  72: 'gemini-3.6-flash',
  73: 'gemini-3.6-flash',
  84: 'gemini-3-flash-preview',
  132: 'gemini-3.5-flash',
  133: 'gemini-3.5-flash',
  187: 'gemini-3.5-flash',
  298: 'gemini-3.7-flash',
  299: 'gemini-3.7-flash',
  300: 'gemini-3.7-flash',
  318: 'gemini-3.8-flash',
  319: 'gemini-3.8-flash',
  320: 'gemini-3.8-flash',
  402: 'claude-opus-5-5',
  417: 'gemini-4-argon',
  418: 'gemini-4-argon',
  419: 'gemini-4-argon',
};
const ALIASES = {
  'gemini-pro-default': 'gemini-3.1-pro',
  'gemini-pro-agent': 'gemini-3.1-pro',
  'gemini-3-flash': 'gemini-3-flash-preview',
  'model_openai_gpt_oss_120b_medium': 'gpt-oss-120b',
};
const UNKNOWN_MODEL = 'antigravity-default';

function roots() {
  const named = envDirs('ANTIGRAVITY_DATA_DIR');
  if (named.length) return existing(named.map((dir) => (path.basename(dir) === 'conversations' ? path.dirname(dir) : dir)));
  const gemini = path.join(home(), '.gemini');
  return existing([
    ...['antigravity', 'antigravity-cli', 'antigravity-ide', 'antigravity-acp'].map((name) => path.join(gemini, name)),
    path.join(home(), '.config', 'antigravity'),
  ]);
}

const placeholder = (number) => PLACEHOLDERS[number] || `antigravity-model-${number}`;
const modelFromId = (id) => (id >= 1000 ? placeholder(id - 1000) : MODEL_IDS[id] || (id ? `antigravity-model-${id}` : ''));

function modelFromText(text) {
  let id = String(text || '').toLowerCase().trim();
  if (!id) return '';
  const held = id.match(/^model_placeholder_m(\d+)$/);
  if (held) return placeholder(Number(held[1]));
  // "Claude Opus 5.5 (Thinking)" -> "claude-opus-5.5", "gemini-3.1-pro-high" -> "gemini-3.1-pro"
  id = id.replace(/\s*\(.*?\)/g, '').replace(/\s+thinking$/, '').trim().replace(/\s+/g, '-');
  return ALIASES[id] || id.replace(/-(?:extra-low|low|medium|high)$/, '').replace(/-tiered$/, '');
}

/** Schemaless protobuf: field number -> values (numbers for varints, bytes for the rest). */
function decode(buffer) {
  const out = new Map();
  let pos = 0;
  const varint = () => {
    let value = 0;
    let scale = 1;
    for (let index = 0; index < 10; index++) {
      if (pos >= buffer.length) throw new Error('truncated');
      const byte = buffer[pos++];
      value += (byte & 0x7f) * scale;
      scale *= 128;
      if (!(byte & 0x80)) return value;
    }
    throw new Error('varint too long');
  };
  while (pos < buffer.length) {
    const tag = varint();
    const wire = tag % 8;
    let value;
    if (wire === 0) value = varint();
    else if (wire === 2) {
      const length = varint();
      if (pos + length > buffer.length) throw new Error('truncated');
      value = buffer.subarray(pos, pos + length);
      pos += length;
    } else if (wire === 1 || wire === 5) {
      pos += wire === 1 ? 8 : 4;
      continue;
    } else throw new Error('unsupported wire type');
    const field = Math.floor(tag / 8);
    if (!out.has(field)) out.set(field, []);
    out.get(field).push(value);
  }
  return out;
}

const tryDecode = (bytes) => {
  try {
    return bytes?.length ? decode(bytes) : null;
  } catch {
    return null;
  }
};
const number = (message, field) => {
  const value = message?.get(field)?.[0];
  return typeof value === 'number' ? value : 0;
};
const bytes = (message, field) => {
  const value = message?.get(field)?.[0];
  return value instanceof Uint8Array ? value : null;
};
const every = (message, field) => (message?.get(field) || []).filter((value) => value instanceof Uint8Array);
const text = (message, field) => {
  const value = bytes(message, field);
  return value ? Buffer.from(value).toString('utf8') : '';
};
const stamp = (value) => {
  const message = tryDecode(value);
  const seconds = number(message, 1);
  return seconds > 0 ? seconds * 1000 + Math.floor(number(message, 2) / 1e6) : NaN;
};

function usageOf(value) {
  const message = tryDecode(value);
  if (!message) return null;
  const think = number(message, 9);
  const out = Math.max(number(message, 3), number(message, 10) + think);
  const usage = { in: number(message, 2), out, cw: number(message, 4), cr: number(message, 5), think: Math.min(think, out) };
  if (usage.in + usage.out + usage.cw + usage.cr === 0) return null;
  usage.modelId = number(message, 1);
  usage.keys = [];
  if (text(message, 11)) usage.keys.push(`response:${text(message, 11)}`);
  if (text(message, 12)) usage.keys.push(`provider:${text(message, 12)}`);
  if (text(message, 7)) usage.keys.push(`message:${text(message, 7)}`);
  return usage;
}

const TOKEN_FIELDS = ['in', 'out', 'cw', 'cr', 'think'];
const sameTokens = (a, b) => a && b && TOKEN_FIELDS.every((field) => a[field] === b[field]);

/** The same call shows up in several rows; calls that share a key are merged by taking the larger count. */
function note(events, byKey, usage, { id, model, ts, fallback = [] }) {
  if (!usage) return;
  const keys = [...usage.keys, ...fallback];
  let event = keys.map((key) => byKey.get(key)).find(Boolean);
  if (!event) {
    event = { id, model: '', ts: NaN, in: 0, out: 0, cw: 0, cr: 0, think: 0 };
    events.push(event);
  }
  for (const field of TOKEN_FIELDS) event[field] = Math.max(event[field], usage[field]);
  event.model ||= model || modelFromId(usage.modelId);
  if (Number.isFinite(ts) && !(event.ts <= ts)) event.ts = ts;
  for (const key of keys) byKey.set(key, event);
}

async function readDatabase(file, events, byKey) {
  const db = await openSqlite(file);
  if (!db) return null;
  try {
    const have = tables(db);
    if (!have.has('gen_metadata')) return NaN;
    const id = path.basename(file, '.db');
    let started = NaN;
    for (const row of rows(db, 'select data from trajectory_metadata_blob')) {
      if (!Number.isFinite(started)) started = stamp(bytes(tryDecode(row.data), 2));
    }

    for (const row of rows(db, 'select idx, metadata from steps where metadata is not null order by idx')) {
      const step = tryDecode(row.metadata);
      if (!step) continue;
      const info = tryDecode(bytes(step, 24));
      const model = modelFromText(text(info, 12) || text(info, 8)) || modelFromId(number(info, 1));
      const ts = stamp(bytes(step, 8) || bytes(step, 1));
      const primary = usageOf(bytes(step, 9));
      note(events, byKey, primary, { id, model, ts, fallback: [`step:${id}:${row.idx}`] });
      retries(every(step, 28), primary).forEach((usage) => note(events, byKey, usage, { id, model, ts }));
    }

    let current = '';
    for (const row of rows(db, 'select idx, data from gen_metadata order by idx')) {
      const root = tryDecode(row.data);
      const chat = tryDecode(bytes(root, 1));
      if (!chat) continue;
      const primary = usageOf(bytes(chat, 4));
      current = modelFromText(text(chat, 19) || text(chat, 21)) || modelFromId(number(chat, 3)) || modelFromId(primary?.modelId) || current;
      const ts = stamp(bytes(tryDecode(bytes(chat, 9)), 4));
      const steps = stepIndices(root);
      const fallback = steps.length ? steps.map((index) => `step:${id}:${index}`) : [`gen:${id}:${row.idx}`];
      note(events, byKey, primary, { id, model: current, ts, fallback });
      retries(every(chat, 17), primary).forEach((usage) => note(events, byKey, usage, { id, model: current, ts }));
    }
    return started;
  } finally {
    db.close();
  }
}

/** Retry records repeat the first attempt once; that copy is not a second call. */
function retries(records, primary) {
  const list = records.map((record) => usageOf(bytes(tryDecode(record), 2))).filter(Boolean);
  const mirror = list.findIndex((usage) => sameTokens(usage, primary));
  if (mirror >= 0) list.splice(mirror, 1);
  return list;
}

function stepIndices(root) {
  const out = [];
  for (const value of root?.get(2) || []) {
    if (typeof value === 'number') out.push(value);
    else {
      try {
        // packed: a run of varints, which decode() cannot read as fields
        let pos = 0;
        while (pos < value.length) {
          let index = 0;
          let scale = 1;
          let byte;
          do {
            byte = value[pos++];
            index += (byte & 0x7f) * scale;
            scale *= 128;
          } while (byte & 0x80 && pos < value.length);
          out.push(index);
        }
      } catch {
        /* leave what we have */
      }
    }
  }
  return out;
}

async function scan({ dirs = roots(), from = -Infinity, to = Infinity, onProgress = () => {} } = {}) {
  const databases = dirs.flatMap((dir) => walk(path.join(dir, 'conversations'), (name) => name.endsWith('.db'), { depth: 0 }));
  const transcripts = dirs.flatMap((dir) =>
    walk(path.join(dir, 'brain'), (name, full) => name === 'transcript.jsonl' && full.includes(`${path.sep}.system_generated${path.sep}`), { depth: 4 }),
  );
  const total = databases.length + transcripts.length;
  const sessions = new Map();
  const sessionFor = (id) => sessions.get(id) || sessions.set(id, newSession('antigravity', id)).get(id);
  const events = [];
  const byKey = new Map();
  const started = new Map();
  const counted = new Set(); // conversations whose tokens came from the database
  let bytesRead = 0;

  // Transcripts first: they name the model in words, which the database often does not.
  const named = new Map(); // conversation -> model the transcript last mentioned
  const rough = []; // token counts from the transcript, used only without a database
  for (let index = 0; index < transcripts.length; index++) {
    onProgress(index, total);
    bytesRead += transcripts[index].size;
    const id = transcripts[index].file.split(`${path.sep}brain${path.sep}`)[1]?.split(path.sep)[0];
    if (!id) continue;
    try {
      for await (const line of readLines(transcripts[index].file)) {
        const record = parse(line);
        const ts = Date.parse(record?.created_at);
        if (!record || !Number.isFinite(ts)) continue;
        if (record.type === 'PLANNER_RESPONSE' && record.model) named.set(id, modelFromText(record.model));
        if (!inRange(ts, from, to)) continue;
        const session = sessionFor(id);
        if (record.type === 'USER_INPUT') {
          const typed = humanText(record.content);
          if (typed) recordPrompt(session, ts, typed);
        } else if (record.type === 'PLANNER_RESPONSE') {
          touch(session, ts);
          for (const call of Array.isArray(record.tool_calls) ? record.tool_calls : []) recordTool(session, call?.name, call?.args);
          const usage = { in: record.input_tokens || 0, out: record.output_tokens || 0, cr: record.cache_read_tokens || 0 };
          if (usage.in + usage.out + usage.cr > 0) rough.push({ id, ts, model: modelFromText(record.model), usage });
        }
      }
    } catch {
      /* skip a transcript we cannot read */
    }
  }

  for (let index = 0; index < databases.length; index++) {
    onProgress(transcripts.length + index, total);
    bytesRead += databases[index].size;
    try {
      const id = path.basename(databases[index].file, '.db');
      const at = await readDatabase(databases[index].file, events, byKey);
      if (at === null) continue; // no SQLite in this Node: the transcript's rough counts stand in
      counted.add(id);
      started.set(id, Number.isFinite(at) ? at : fs.statSync(databases[index].file).mtimeMs);
    } catch {
      /* skip a database we cannot read */
    }
  }
  for (const event of events) {
    const ts = Number.isFinite(event.ts) ? event.ts : started.get(event.id);
    if (!inRange(ts, from, to)) continue;
    const model = (!event.model || event.model.startsWith('antigravity-model-') ? named.get(event.id) : '') || event.model || UNKNOWN_MODEL;
    addTurn(sessionFor(event.id), { ts, model, usage: event });
  }
  for (const turn of rough) {
    if (!counted.has(turn.id)) addTurn(sessionFor(turn.id), { ts: turn.ts, model: turn.model || UNKNOWN_MODEL, usage: turn.usage });
  }
  return { sessions: [...sessions.values()].filter(finish), files: total, bytes: bytesRead };
}

export default { id: 'antigravity', name: 'Antigravity', verified: true, roots, scan };
