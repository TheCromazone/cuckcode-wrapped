// Claude Code: ~/.claude/projects/<project>/<session>.jsonl, with subagent
// transcripts beside them. Checked against real transcripts.

import path from 'node:path';
import { costOf } from '../pricing.mjs';
import { envDirs, existing, home, parse, readLines, walk } from '../fsutil.mjs';
import {
  bump,
  dayBucket,
  dayKey,
  finish,
  humanText,
  inRange,
  modelTotals,
  newSession,
  recordPrompt,
  recordTool,
  touch,
} from '../session.mjs';

const RELEVANT = /"type":"(?:user|assistant|system|custom-title|summary|pr-link)"/;
const USAGE_FIELDS = ['in', 'out', 'cr', 'cw5', 'cw1', 'think', 'web'];

function roots() {
  const dirs = [...envDirs('CLAUDE_CONFIG_DIR')];
  dirs.push(path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'claude'), path.join(home(), '.claude'));
  return existing(dirs.map((dir) => path.join(dir, 'projects')));
}

function readUsage(usage, speedHint) {
  const u = usage || {};
  const write = u.cache_creation_input_tokens || 0;
  const cw1 = Math.min(write, u.cache_creation?.ephemeral_1h_input_tokens || 0);
  return {
    in: u.input_tokens || 0,
    out: u.output_tokens || 0,
    cr: u.cache_read_input_tokens || 0,
    cw5: write - cw1,
    cw1,
    think: u.output_tokens_details?.thinking_tokens || 0,
    web: u.server_tool_use?.web_search_requests || 0,
    fast: (u.speed || speedHint) === 'fast',
  };
}

async function scan({ dirs = roots(), from = -Infinity, to = Infinity, onProgress = () => {} } = {}) {
  const files = dirs.flatMap((dir) => walk(dir, (name) => name.endsWith('.jsonl')));
  const sessions = new Map();
  const seenInEarlierFiles = new Set(); // message ids, so resumed or forked copies count once
  let bytes = 0;
  for (let index = 0; index < files.length; index++) {
    onProgress(index, files.length);
    bytes += files[index].size;
    await scanFile(files[index].file, { sessions, seenInEarlierFiles, from, to });
  }
  return { sessions: [...sessions.values()].filter(finish), files: files.length, bytes };
}

async function scanFile(file, { sessions, seenInEarlierFiles, from, to }) {
  const fallbackId = path.basename(file, '.jsonl');
  const messages = new Map(); // message id -> usage counted so far (one response spans several lines)
  const toolIds = new Set();
  const sessionFor = (id) => {
    const key = id || fallbackId;
    let session = sessions.get(key);
    if (!session) sessions.set(key, (session = newSession('claude-code', key)));
    return session;
  };

  for await (const line of readLines(file)) {
    if (!RELEVANT.test(line)) continue;
    const record = parse(line);
    if (!record) continue;
    const session = sessionFor(record.sessionId);

    if (record.type === 'custom-title') {
      if (record.customTitle) session.title = String(record.customTitle).slice(0, 120);
      continue;
    }
    if (record.type === 'summary') {
      if (record.summary && !session.title) session.title = String(record.summary).slice(0, 120);
      continue;
    }
    if (record.type === 'pr-link') {
      if (record.prUrl && !session.prs.includes(record.prUrl)) session.prs.push(record.prUrl);
      continue;
    }

    const ts = Date.parse(record.timestamp);
    if (!inRange(ts, from, to)) continue;

    if (record.type === 'system') {
      if (record.subtype === 'compact_boundary') {
        session.compactions++;
        const meta = record.compactMetadata || {};
        if (meta.preTokens > 0) session.dropped += Math.max(0, meta.preTokens - (meta.postTokens || 0));
      } else if (record.subtype === 'api_error') session.apiErrors++;
      continue;
    }

    if (record.type === 'assistant' && record.message) {
      readAssistant(record, session, ts, { messages, toolIds, seenInEarlierFiles });
    } else if (record.type === 'user' && record.message) {
      readUser(record, session, ts);
    } else continue;

    touch(session, ts, !record.isSidechain);
    if (!record.isSidechain) {
      if (!session.cwd && record.cwd) session.cwd = record.cwd;
      if (!session.branch && record.gitBranch) session.branch = record.gitBranch;
    }
  }
  for (const id of messages.keys()) seenInEarlierFiles.add(id);
}

function readAssistant(record, session, ts, { messages, toolIds, seenInEarlierFiles }) {
  const message = record.message;
  const model = message.model;
  if (!model || model === '<synthetic>') return;
  const id = message.id || record.uuid;
  if (seenInEarlierFiles.has(id)) return;

  const totals = modelTotals(session, model, 'anthropic');
  let entry = messages.get(id);
  if (!entry) {
    entry = { usage: { in: 0, out: 0, cr: 0, cw5: 0, cw1: 0, think: 0, web: 0, fast: false }, cost: 0, day: dayKey(ts), ts };
    messages.set(id, entry);
    if (record.isSidechain) session.sideTurns++;
    else session.turns++;
    if (record.effort) bump(session.effort, record.effort);
    if (record.entrypoint) bump(session.entry, record.entrypoint);
    totals.turns++;
  }
  if (message.stop_reason === 'refusal' && !entry.refused) {
    entry.refused = true;
    session.refusals++;
  }

  // One response is written as several lines; later lines carry the final counts.
  const day = dayBucket(session, entry.ts);
  const usage = readUsage(message.usage, record.speed);
  entry.usage.fast ||= usage.fast;
  for (const field of USAGE_FIELDS) {
    const delta = usage[field] - entry.usage[field];
    if (delta <= 0) continue;
    entry.usage[field] = usage[field];
    totals[field] += delta;
    if (field !== 'think' && field !== 'web') day.tok += delta;
  }
  const cost = costOf(model, entry.usage);
  const costDelta = cost - entry.cost;
  entry.cost = cost;
  totals.cost += costDelta;
  session.cost += costDelta;
  day.cost += costDelta;

  if (record.thinkingDurationMs > 0) session.thinkMs += record.thinkingDurationMs;

  for (const block of Array.isArray(message.content) ? message.content : []) {
    if (block?.type !== 'tool_use' || toolIds.has(block.id)) continue;
    toolIds.add(block.id);
    recordTool(session, block.name, block.input);
  }
}

function readUser(record, session, ts) {
  const content = record.message.content;
  let raw = '';
  if (typeof content === 'string') raw = content;
  else if (Array.isArray(content)) {
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string') raw += (raw ? '\n' : '') + block.text;
      else if (block?.type === 'tool_result' && block.is_error) session.toolErrors++;
    }
  }

  const decision = record.permissionDecision;
  if (decision) {
    if (decision.decision && decision.decision !== 'accept') session.perm.denied++;
    else if (decision.reasonType === 'classifier') session.perm.classifier++;
    else if (String(decision.source || '').startsWith('user')) session.perm.user++;
    else session.perm.rule++;
  }

  if (!raw || record.isSidechain || record.isMeta || record.isCompactSummary) return;
  if (raw.trimStart().startsWith('[Request interrupted')) {
    session.interrupts++;
    return;
  }
  const command = raw.match(/<command-name>\s*(\/?[\w:.-]+)\s*<\/command-name>/);
  if (command) {
    bump(session.slash, command[1].startsWith('/') ? command[1] : `/${command[1]}`);
    return;
  }
  const text = humanText(raw);
  if (text) recordPrompt(session, ts, text);
}

export default { id: 'claude-code', name: 'Claude Code', verified: true, roots, scan };
