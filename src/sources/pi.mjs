// Pi: ~/.pi/agent/sessions/<project>/<prefix>_<sessionId>.jsonl. Built from
// published format notes, not checked against real sessions.

import path from 'node:path';
import { envDirs, existing, home, parse, readLines, walk } from '../fsutil.mjs';
import { addTurn, finish, humanText, inRange, newSession, recordPrompt, recordTool, toMs } from '../session.mjs';

const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
// Calls that happen off the transcript (titles, judges, cache warming, summaries) still cost tokens.
const USAGE_TYPES = new Set(['usage', 'model_usage', 'compaction', 'branch_summary']);

function roots() {
  const named = envDirs('PI_AGENT_DIR');
  return existing(named.length ? named : [path.join(home(), '.pi', 'agent', 'sessions')]);
}

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n')
      : '';

async function scanFile({ file, dir }, { sessions, seen, from, to }) {
  const stem = path.basename(file, '.jsonl');
  const id = stem.includes('_') ? stem.slice(stem.indexOf('_') + 1) : stem;
  let session = sessions.get(id);
  if (!session) sessions.set(id, (session = newSession('pi', id)));
  const project = path.relative(dir, file).split(path.sep)[0];
  if (!session.project && project !== path.basename(file)) session.project = project.replace(/^-+|-+$/g, '');
  let lastModel = '';

  for await (const line of readLines(file)) {
    const record = parse(line);
    if (!record || typeof record !== 'object') continue;
    if (record.type === 'title') {
      if (typeof record.title === 'string' && record.title.trim()) session.title = record.title.trim().slice(0, 120);
      continue;
    }
    if (record.type === 'session') {
      if (!session.cwd && typeof record.cwd === 'string') session.cwd = record.cwd;
      continue;
    }
    // A fork starts with a copy of its parent's entries, ids and timestamps included.
    if (record.id != null) {
      const mark = `${dir}\n${record.id}\n${record.timestamp}`;
      if (seen.has(mark)) continue;
      seen.add(mark);
    }
    const ts = toMs(record.timestamp);
    if (!inRange(ts, from, to)) continue;

    const message = record.type === 'message' && record.message && typeof record.message === 'object' ? record.message : null;
    if (record.type === 'compaction') session.compactions++;
    if (message?.role === 'user') {
      const text = humanText(textOf(message.content));
      if (text) recordPrompt(session, ts, text);
      continue;
    }
    const main = message?.role === 'assistant';
    if (main) {
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (block?.type === 'toolCall' && typeof block.name === 'string') recordTool(session, block.name, block.arguments);
      }
    }
    const carrier = message ? (main || message.role === 'toolResult' ? message : null) : USAGE_TYPES.has(record.type) ? record : null;
    const usage = carrier?.usage;
    if (!usage || typeof usage !== 'object') continue;
    const model = typeof carrier.model === 'string' && carrier.model ? carrier.model : lastModel;
    if (main && model) lastModel = model;
    const tokens = { in: count(usage.input), out: count(usage.output), cr: count(usage.cacheRead), cw: count(usage.cacheWrite) };
    if (!model || tokens.in + tokens.out + tokens.cr + tokens.cw === 0) continue;
    const provider = typeof carrier.provider === 'string' ? carrier.provider : '';
    addTurn(session, { ts, model, provider, usage: tokens, reported: count(usage.cost?.total), side: !main });
  }
}

async function scan({ dirs = roots(), from = -Infinity, to = Infinity, onProgress = () => {} } = {}) {
  const files = dirs
    .flatMap((dir) =>
      walk(dir, (name, full) => name.endsWith('.jsonl') && !/subagent-artifacts[\\/]/.test(full)).map((entry) => ({ ...entry, dir })),
    )
    // File names start with a timestamp, so a parent is read before the forks that copied it.
    .sort((a, b) => path.basename(a.file).localeCompare(path.basename(b.file)));
  const ctx = { sessions: new Map(), seen: new Set(), from, to };
  let bytes = 0;
  for (let index = 0; index < files.length; index++) {
    onProgress(index, files.length);
    bytes += files[index].size;
    try {
      await scanFile(files[index], ctx);
    } catch {
      /* one unreadable session does not stop the rest */
    }
  }
  return { sessions: [...ctx.sessions.values()].filter(finish), files: files.length, bytes };
}

export default { id: 'pi', name: 'Pi', verified: false, roots, scan };
