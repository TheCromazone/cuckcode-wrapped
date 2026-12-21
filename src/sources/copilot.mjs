// GitHub Copilot CLI: ~/.copilot/session-state/<sessionId>/events.jsonl. Built from
// published format notes, not checked against real logs. OpenTelemetry exports are not read.

import path from 'node:path';
import { envDirs, existing, home, parse, readLines, walk } from '../fsutil.mjs';
import { addTurn, finish, humanText, inRange, newSession, recordPrompt, recordTool, toMs } from '../session.mjs';

const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
const NANO_AIU_USD = 0.01 / 1e9; // Copilot bills in AI units: 1 AIU = $0.01
const FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'];
const bare = (model) => String(model).replace(/-1m(?:-internal)?$/, '');

function roots() {
  const named = envDirs('COPILOT_HOME');
  return existing((named.length ? named : [path.join(home(), '.copilot')]).map((dir) => path.join(dir, 'session-state')));
}

/** inputTokens includes cache reads and writes; reasoning is already inside outputTokens. */
function usageOf(raw) {
  const cr = count(raw.cacheReadTokens);
  const cw = count(raw.cacheWriteTokens);
  const out = count(raw.outputTokens);
  const usage = { in: Math.max(0, count(raw.inputTokens) - cr - cw), out, cr, cw, think: Math.min(count(raw.reasoningTokens), out) };
  return usage.in + usage.out + usage.cr + usage.cw === 0 ? null : usage;
}

async function scanFile(file, { sessions, seen, from, to }) {
  let id = path.basename(path.dirname(file));
  let cwd = '';
  let opening = null;
  const prompts = [];
  const tools = [];
  const receipts = [];
  const snapshots = [];
  for await (const line of readLines(file)) {
    const event = parse(line);
    if (!event || typeof event !== 'object') continue;
    const data = event.data && typeof event.data === 'object' ? event.data : {};
    const ts = toMs(event.timestamp);
    if (event.type === 'session.start') {
      if (typeof data.sessionId === 'string' && data.sessionId) id = data.sessionId;
      cwd = data.context?.cwd ?? data.cwd ?? cwd;
      if (typeof data.prompt === 'string') opening = { ts, text: data.prompt };
    } else if (event.type === 'user.message' || event.type === 'tool.execution_start') {
      // A resumed session can replay earlier events under the same event id.
      if (event.id != null && seen.has(`event\n${event.id}`)) continue;
      if (event.id != null) seen.add(`event\n${event.id}`);
      if (event.type === 'user.message') prompts.push({ ts, text: data.content ?? data.text });
      else tools.push({ ts, name: data.toolName ?? data.name, input: data.arguments ?? data.input });
    } else if (event.type === 'session.usage_record') {
      if (data.usage && typeof data.usage === 'object') receipts.push({ ts, usage: data.usage });
    } else if (event.type === 'session.shutdown' || event.type === 'session.usage_checkpoint') {
      if (data.modelMetrics && typeof data.modelMetrics === 'object') snapshots.push({ ts, metrics: data.modelMetrics });
    }
  }

  let session = sessions.get(id);
  if (!session) sessions.set(id, (session = newSession('copilot-cli', id)));
  if (!session.cwd && typeof cwd === 'string') session.cwd = cwd;
  for (const { ts, text } of prompts.length ? prompts : opening ? [opening] : []) {
    if (!inRange(ts, from, to)) continue;
    const clean = typeof text === 'string' ? humanText(text) : null;
    if (clean !== '') recordPrompt(session, ts, clean);
  }
  for (const { ts, name, input } of tools) if (inRange(ts, from, to) && typeof name === 'string') recordTool(session, name, input);

  for (const { ts, usage: raw } of receipts) {
    const sequence = raw.accounting?.sequence;
    if (sequence != null) {
      const mark = `${raw.accounting.sourceSessionId ?? id}\n${sequence}`;
      if (seen.has(mark)) continue;
      seen.add(mark);
    }
    const usage = usageOf(raw);
    if (!usage || !inRange(ts, from, to) || typeof raw.model !== 'string') continue;
    const reported = count(raw.copilotUsage?.totalNanoAiu) * NANO_AIU_USD;
    addTurn(session, { ts, model: bare(raw.model), usage, reported, side: raw.interactionType === 'conversation-subagent' });
  }
  if (receipts.length) return; // per-call receipts are exact; the snapshots would count the same calls again

  // Without receipts, shutdown and checkpoint events carry running totals per model: count what each one added.
  const previous = {};
  for (const { ts, metrics } of snapshots) {
    for (const [name, metric] of Object.entries(metrics)) {
      const now = { requests: count(metric?.requests?.count), aiu: count(metric?.totalNanoAiu) };
      for (const field of FIELDS) now[field] = count(metric?.usage?.[field]);
      const before = previous[name] || {};
      previous[name] = now;
      const added = Object.fromEntries(Object.entries(now).map(([field, value]) => [field, Math.max(0, value - (before[field] || 0))]));
      const usage = usageOf(added);
      if (!usage || !inRange(ts, from, to)) continue;
      const model = bare(name);
      addTurn(session, { ts, model, usage, reported: added.aiu * NANO_AIU_USD });
      if (added.requests > 1) {
        session.turns += added.requests - 1;
        session.models[model].turns += added.requests - 1;
      }
    }
  }
}

async function scan({ dirs = roots(), from = -Infinity, to = Infinity, onProgress = () => {} } = {}) {
  const files = dirs.flatMap((dir) => walk(dir, (name) => name === 'events.jsonl', { depth: 2 }));
  const ctx = { sessions: new Map(), seen: new Set(), from, to };
  let bytes = 0;
  for (let index = 0; index < files.length; index++) {
    onProgress(index, files.length);
    bytes += files[index].size;
    try {
      await scanFile(files[index].file, ctx);
    } catch {
      /* one unreadable session does not stop the rest */
    }
  }
  return { sessions: [...ctx.sessions.values()].filter(finish), files: files.length, bytes };
}

export default { id: 'copilot-cli', name: 'Copilot CLI', verified: false, roots, scan };
