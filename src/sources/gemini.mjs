// Gemini CLI: ~/.gemini/tmp/<project>/chats/session-*.jsonl; older versions wrote
// one .json document per session. Built from published format notes, not checked
// against real logs.

import fs from 'node:fs';
import path from 'node:path';
import { envDirs, existing, home, parse, readJson, readLines, walk } from '../fsutil.mjs';
import { addTurn, finish, humanText, inRange, newSession, recordPrompt, recordTool, toMs } from '../session.mjs';

const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('\n')
      : '';

function roots() {
  const named = envDirs('GEMINI_DATA_DIR');
  return existing(named.length ? named : [path.join(home(), '.gemini', 'tmp')]);
}

/** Session metadata plus its messages by id. In JSONL a later line with the same id replaces the earlier one. */
async function load(file) {
  const meta = {};
  const messages = new Map();
  const keep = (message) => {
    if (message && typeof message === 'object') messages.set(message.id ?? `#${messages.size}`, message);
  };
  if (!file.endsWith('.jsonl')) {
    const doc = readJson(file);
    if (!doc || Array.isArray(doc) || !Array.isArray(doc.messages)) return null;
    const { messages: list, ...rest } = doc;
    list.forEach(keep);
    return { meta: rest, messages, dated: false };
  }
  let model;
  for await (const line of readLines(file)) {
    const record = parse(line);
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
    if (record.$set && typeof record.$set === 'object') {
      // `$set.messages` rewrites the whole history. Union it: tokens already spent stay spent.
      const { messages: rewritten, ...rest } = record.$set;
      Object.assign(meta, rest);
      if (Array.isArray(rewritten)) rewritten.forEach(keep);
      continue;
    }
    if (record.$patch || record.$rewindTo) continue; // neither touches token counts, and a rewind does not refund them
    if (typeof record.sessionId === 'string') meta.sessionId = record.sessionId;
    if (typeof record.model === 'string') model = record.model;
    if (!record.type) Object.assign(meta, record);
    else keep(record.model || !model ? record : { ...record, model });
  }
  return { meta, messages, dated: true };
}

function read(session, message, ts, side) {
  if (message.type === 'user') {
    const text = side ? '' : humanText(textOf(message.content));
    if (text) recordPrompt(session, ts, text);
    return;
  }
  if (message.type !== 'gemini') return;
  for (const call of Array.isArray(message.toolCalls) ? message.toolCalls : []) {
    if (typeof call?.name === 'string') recordTool(session, call.name, call.args);
  }
  const tokens = message.tokens;
  if (!tokens || typeof tokens !== 'object' || typeof message.model !== 'string') return;
  let input = count(tokens.input);
  const [output, cached, thoughts, tool] = [tokens.output, tokens.cached, tokens.thoughts, tokens.tool].map(count);
  // The prompt count normally includes the cached part; when the total confirms that, take it back out.
  if (cached > 0 && count(tokens.total) === input + output + thoughts + tool) input -= Math.min(input, cached);
  if (input + output + cached + thoughts + tool === 0) return;
  const usage = { in: input + tool, out: output + thoughts, cr: cached, think: thoughts };
  addTurn(session, { ts, model: message.model, provider: 'google', usage, side });
}

async function scan({ dirs = roots(), from = -Infinity, to = Infinity, onProgress = () => {} } = {}) {
  const files = dirs.flatMap((dir) => walk(dir, (name) => /\.jsonl?$/.test(name)).map((entry) => ({ ...entry, dir })));
  const sessions = new Map();
  const seen = new Set(); // session + message id, so a session stored twice counts once
  let bytes = 0;
  for (let index = 0; index < files.length; index++) {
    onProgress(index, files.length);
    const { file, size, dir } = files[index];
    bytes += size;
    try {
      const loaded = await load(file);
      if (!loaded) continue;
      const { meta, messages, dated } = loaded;
      const id = typeof meta.sessionId === 'string' && meta.sessionId ? meta.sessionId : path.basename(file).replace(/\.jsonl?$/, '');
      let session = sessions.get(id);
      if (!session) sessions.set(id, (session = newSession('gemini-cli', id)));
      const project = path.relative(dir, file).split(path.sep)[0];
      if (!session.project && project !== path.basename(file)) {
        session.project = /^[0-9a-f]{16,}$/.test(project) ? project.slice(0, 8) : project;
      }
      if (!session.title && typeof meta.summary === 'string') session.title = meta.summary.slice(0, 120);
      const folder = path.dirname(file);
      const side = meta.kind === 'subagent' || (path.basename(folder) !== 'chats' && path.basename(path.dirname(folder)) === 'chats');
      // A JSONL line needs its own timestamp; a whole-document session may fall back to the session's.
      const fallback = dated ? NaN : [meta.startTime, meta.lastUpdated, fs.statSync(file).mtimeMs].map(toMs).find(Number.isFinite);
      for (const [key, message] of messages) {
        if (message.id != null) {
          const mark = `${id}\n${key}`;
          if (seen.has(mark)) continue;
          seen.add(mark);
        }
        let ts = toMs(message.timestamp ?? message.created_at);
        if (!Number.isFinite(ts)) ts = fallback;
        if (inRange(ts, from, to)) read(session, message, ts, side);
      }
    } catch {
      /* one unreadable session does not stop the rest */
    }
  }
  return { sessions: [...sessions.values()].filter(finish), files: files.length, bytes };
}

export default { id: 'gemini-cli', name: 'Gemini CLI', verified: false, roots, scan };
