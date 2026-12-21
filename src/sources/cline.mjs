// Cline, and the Roo Code and Kilo Code forks that kept its layout:
// <editor globalStorage>/<extension id>/tasks/<id>/ui_messages.json for the editor
// extension, ~/.cline/.../sessions/<id>/<id>.messages.json for the CLI. Built from
// published format notes, not checked against real tasks.

import path from 'node:path';
import { envDirs, existing, home, parse, readJson, walk } from '../fsutil.mjs';
import { addTurn, finish, humanText, inRange, newSession, recordPrompt, recordTool, toMs } from '../session.mjs';

const EXTENSIONS = { 'saoudrizwan.claude-dev': 'cline', 'rooveterinaryinc.roo-cline': 'roo-code', 'kilocode.kilo-code': 'kilo-code' };
const EDITORS = ['Code', 'Code - Insiders', 'Cursor', 'Windsurf', 'VSCodium'];
// The extension logs what it showed the person, not the tool it called.
const SHOWN_TOOLS = { readFile: 'read_file', editedExistingFile: 'edit_file', newFileCreated: 'write_to_file', searchFiles: 'search_files' };
const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
const known = (model) => (typeof model === 'string' && model && !/^unknown$/i.test(model) ? model : '');
const harnessOf = (dir) => Object.entries(EXTENSIONS).find(([id]) => dir.includes(id))?.[1] || 'cline';

function roots() {
  const named = envDirs('CLINE_DATA_DIR');
  if (named.length) return existing(named);
  const configs = [path.join(home(), 'Library', 'Application Support'), path.join(home(), '.config'), process.env.APPDATA];
  const dirs = [path.join(home(), '.cline')];
  for (const config of configs.filter(Boolean)) {
    for (const editor of EDITORS) for (const id of Object.keys(EXTENSIONS)) dirs.push(path.join(config, editor, 'User', 'globalStorage', id));
  }
  return existing(dirs);
}

/** Editor extension: an array of UI events; finished requests are `api_req_started` rows whose text is JSON. */
function readTask(session, events, file, { from, to }) {
  // Older builds did not stamp the model on each request; the task's own record of model switches fills in.
  const switches = readJson(path.join(path.dirname(file), 'task_metadata.json'), 1024 * 1024)?.model_usage;
  const modelAt = (ts) => {
    const list = (Array.isArray(switches) ? switches : []).filter((entry) => known(entry?.model_id));
    const entry = list.filter((item) => item.ts <= ts).pop() || list[0];
    return entry ? { modelId: entry.model_id, providerId: entry.model_provider_id } : {};
  };
  for (const event of events) {
    const ts = toMs(event?.ts);
    if (!event || typeof event !== 'object' || event.partial || !inRange(ts, from, to)) continue;
    const kind = event.type === 'ask' ? event.ask : event.say;
    if (event.type === 'say' && (kind === 'task' || kind === 'user_feedback')) {
      const text = humanText(event.text);
      if (text) recordPrompt(session, ts, text);
    } else if (event.type === 'ask' && kind === 'command') recordTool(session, 'execute_command', { command: event.text });
    else if (kind === 'tool') {
      const shown = parse(event.text);
      if (typeof shown?.tool === 'string') recordTool(session, SHOWN_TOOLS[shown.tool] || shown.tool, shown);
    } else if (event.type === 'say' && kind === 'api_req_started') {
      const usage = parse(event.text);
      const info = event.modelInfo && typeof event.modelInfo === 'object' ? event.modelInfo : modelAt(ts);
      if (!usage || !Number.isFinite(usage.tokensIn) || !Number.isFinite(usage.tokensOut) || !known(info.modelId)) continue;
      const tokens = { in: count(usage.tokensIn), out: count(usage.tokensOut), cr: count(usage.cacheReads), cw: count(usage.cacheWrites) };
      if (tokens.in + tokens.out + tokens.cr + tokens.cw === 0) continue;
      addTurn(session, { ts, model: info.modelId, provider: info.providerId || '', usage: tokens, reported: count(usage.cost) });
    }
  }
}

/** CLI: { sessionId, messages }, where assistant messages carry `metrics` whose input count includes the cache. */
function readTranscript(session, messages, seen, { from, to }) {
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const ts = toMs(message.ts ?? message.timestamp);
    if (!inRange(ts, from, to)) continue;
    if (message.id != null) {
      const mark = `${session.id}\n${message.id}`;
      if (seen.has(mark)) continue;
      seen.add(mark);
    }
    if (message.role === 'user') {
      const text = humanText(typeof message.content === 'string' ? message.content : '');
      if (text) recordPrompt(session, ts, text);
      continue;
    }
    const metrics = message.role === 'assistant' && message.metrics && typeof message.metrics === 'object' ? message.metrics : null;
    const model = known(message.modelInfo?.id);
    if (!metrics || !model || !Number.isFinite(metrics.inputTokens) || !Number.isFinite(metrics.outputTokens)) continue;
    const cr = count(metrics.cacheReadTokens);
    const cw = count(metrics.cacheWriteTokens);
    const input = count(metrics.inputTokens);
    if (cr + cw > input || input + count(metrics.outputTokens) === 0) continue; // inconsistent or placeholder row
    const usage = { in: input - cr - cw, out: count(metrics.outputTokens), cr, cw };
    addTurn(session, { ts, model, provider: message.modelInfo.provider || '', usage, reported: count(metrics.cost) });
  }
}

async function scan({ dirs = roots(), from = -Infinity, to = Infinity, onProgress = () => {} } = {}) {
  const wanted = (name) => name === 'ui_messages.json' || name.endsWith('.messages.json');
  const files = [];
  for (const dir of dirs) {
    for (const part of ['tasks', path.join('data', 'tasks'), path.join('data', 'sessions'), 'sessions']) {
      files.push(...walk(path.join(dir, part), wanted, { depth: 2 }).map((entry) => ({ ...entry, harness: harnessOf(dir) })));
    }
  }
  const sessions = new Map();
  const seen = new Set();
  let bytes = 0;
  for (let index = 0; index < files.length; index++) {
    onProgress(index, files.length);
    const { file, size, harness } = files[index];
    bytes += size;
    try {
      const doc = readJson(file);
      const transcript = !Array.isArray(doc) && Array.isArray(doc?.messages);
      if (!Array.isArray(doc) && !transcript) continue;
      const id = (transcript && typeof doc.sessionId === 'string' && doc.sessionId) || path.basename(path.dirname(file));
      const key = `${harness}:${id}`;
      let session = sessions.get(key);
      if (!session) sessions.set(key, (session = newSession(harness, id)));
      if (transcript) readTranscript(session, doc.messages, seen, { from, to });
      else readTask(session, doc, file, { from, to });
    } catch {
      /* one unreadable task does not stop the rest */
    }
  }
  return { sessions: [...sessions.values()].filter(finish), files: files.length, bytes };
}

export default { id: 'cline', name: 'Cline', verified: false, roots, scan };
