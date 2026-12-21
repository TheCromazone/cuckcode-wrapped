// Amp: ~/.local/share/amp/threads/T-<uuid>.json, one thread per file. Built from
// published format notes, not checked against real threads. Amp bills in credits,
// not dollars, so cost comes from list prices only.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { envDirs, existing, home, readJson, walk } from '../fsutil.mjs';
import { addTurn, finish, humanText, inRange, newSession, recordPrompt, recordTool, toMs } from '../session.mjs';

const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

function roots() {
  const named = envDirs('AMP_DATA_DIR');
  return existing((named.length ? named : [path.join(home(), '.local', 'share', 'amp')]).map((dir) => path.join(dir, 'threads')));
}

function readThread(thread, fallbackId, { sessions, from, to }) {
  const id = typeof thread.id === 'string' && thread.id ? thread.id : fallbackId;
  const session = sessions.get(id) || newSession('amp', id);
  sessions.set(id, session);
  if (typeof thread.title === 'string') session.title = thread.title.slice(0, 120);
  const tree = thread.env?.initial?.trees?.[0]?.uri;
  if (typeof tree === 'string' && tree.startsWith('file://')) {
    try {
      session.cwd = fileURLToPath(tree, { windows: /^file:\/\/\/[a-z](?::|%3a)/i.test(tree) });
    } catch {
      /* not a path we can read */
    }
  }

  const messages = (Array.isArray(thread.messages) ? thread.messages : []).filter((message) => message && typeof message === 'object');
  let earliest = toMs(thread.created);
  const turn = (ts, model, raw) => {
    if (!inRange(ts, from, to) || typeof model !== 'string' || !model) return;
    const usage = { in: count(raw.input), out: count(raw.output), cr: count(raw.cacheRead), cw: count(raw.cacheWrite) };
    if (usage.in + usage.out === 0) usage.in = count(raw.total); // some rows carry only a total: counted as input
    if (usage.in + usage.out + usage.cr + usage.cw === 0) return;
    if (!Number.isFinite(earliest) || ts < earliest) earliest = ts;
    addTurn(session, { ts, model, usage });
  };

  const events = thread.usageLedger?.events;
  if (Array.isArray(events)) {
    // An older thread keeps a ledger; its messages then only add the cache counts.
    const byId = new Map(messages.filter((message) => message.messageId != null).map((message) => [String(message.messageId), message]));
    for (const event of events) {
      if (!event || typeof event !== 'object') continue;
      const tokens = event.tokens && typeof event.tokens === 'object' ? event.tokens : {};
      const cache = byId.get(String(event.toMessageId))?.usage || {};
      turn(toMs(event.timestamp), event.model, { ...tokens, cacheRead: cache.cacheReadInputTokens, cacheWrite: cache.cacheCreationInputTokens });
    }
  } else {
    for (const message of messages) {
      const usage = message.role === 'assistant' && message.usage && typeof message.usage === 'object' ? message.usage : null;
      if (!usage) continue;
      turn(toMs(usage.timestamp ?? message.timestamp), usage.model ?? message.model, {
        input: usage.inputTokens,
        output: usage.outputTokens,
        total: usage.totalTokens,
        cacheRead: usage.cacheReadInputTokens,
        cacheWrite: usage.cacheCreationInputTokens,
      });
    }
  }

  // Prompts and tool calls are only loosely dated: each takes the latest time seen so far in the thread.
  let clock = earliest;
  for (const message of messages) {
    const at = toMs(message.meta?.sentAt ?? message.timestamp ?? message.usage?.timestamp);
    if (Number.isFinite(at)) clock = at;
    if (!inRange(clock, from, to)) continue;
    const blocks = Array.isArray(message.content) ? message.content : [];
    if (message.role === 'user') {
      const raw = typeof message.content === 'string' ? message.content : blocks.map((block) => (block?.type === 'text' ? block.text || '' : '')).join('\n');
      const text = humanText(raw);
      if (text) recordPrompt(session, clock, text);
    } else if (message.role === 'assistant') {
      for (const block of blocks) if (block?.type === 'tool_use' && typeof block.name === 'string') recordTool(session, block.name, block.input);
    }
  }
}

async function scan({ dirs = roots(), from = -Infinity, to = Infinity, onProgress = () => {} } = {}) {
  const files = dirs.flatMap((dir) => walk(dir, (name) => name.endsWith('.json'), { depth: 0 }));
  const ctx = { sessions: new Map(), from, to };
  let bytes = 0;
  for (let index = 0; index < files.length; index++) {
    onProgress(index, files.length);
    bytes += files[index].size;
    try {
      const thread = readJson(files[index].file);
      if (thread && typeof thread === 'object' && !Array.isArray(thread)) readThread(thread, path.basename(files[index].file, '.json'), ctx);
    } catch {
      /* one unreadable thread does not stop the rest */
    }
  }
  return { sessions: [...ctx.sessions.values()].filter(finish), files: files.length, bytes };
}

export default { id: 'amp', name: 'Amp', verified: false, roots, scan };
