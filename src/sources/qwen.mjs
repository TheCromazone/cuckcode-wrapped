// Qwen Code: ~/.qwen/projects/<project>/chats/*.jsonl and chats/archive/*.jsonl.
// Built from published format notes, not checked against real logs.

import path from 'node:path';
import { envDirs, existing, home, parse, readLines, walk } from '../fsutil.mjs';
import { addTurn, finish, humanText, inRange, newSession, recordPrompt, recordTool, toMs } from '../session.mjs';

const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

function roots() {
  const named = envDirs('QWEN_DATA_DIR');
  return existing((named.length ? named : [path.join(home(), '.qwen')]).map((dir) => path.join(dir, 'projects')));
}

/** { in, out, cr, think, extra } from a usageMetadata block, or null when it holds nothing. */
function usageOf(meta) {
  const prompt = count(meta.promptTokenCount);
  const total = count(meta.totalTokenCount);
  const thoughts = count(meta.thoughtsTokenCount);
  const hasCandidates = Number.isFinite(meta.candidatesTokenCount);
  const cr = Math.min(count(meta.cachedContentTokenCount), prompt); // the prompt count includes the cached part
  let output = Math.max(0, total - prompt);
  if (hasCandidates) output = total > prompt ? Math.min(count(meta.candidatesTokenCount), total - prompt) : count(meta.candidatesTokenCount);
  else if (!Number.isFinite(meta.promptTokenCount)) output = 0;
  // Whatever the total holds beyond prompt and candidates is thinking that was reported outside them.
  const extra = !hasCandidates && total === 0 ? thoughts : Math.max(0, total - prompt - output);
  const usage = { in: prompt - cr, out: output + extra, cr, think: Math.min(thoughts, output + extra), extra };
  return usage.in + usage.out + usage.cr === 0 ? null : usage;
}

async function scan({ dirs = roots(), from = -Infinity, to = Infinity, onProgress = () => {} } = {}) {
  const inChats = (name, full) => name.endsWith('.jsonl') && /[\\/]chats[\\/](?:archive[\\/])?[^\\/]+$/.test(full);
  const files = dirs.flatMap((dir) => walk(dir, inChats, { depth: 3 }).map((entry) => ({ ...entry, dir })));
  const sessions = new Map();
  const seen = new Set(); // the same record can sit in both the live file and the archive: first one wins
  let bytes = 0;
  for (let index = 0; index < files.length; index++) {
    onProgress(index, files.length);
    const { file, size, dir } = files[index];
    bytes += size;
    const project = path.relative(dir, file).split(path.sep)[0];
    const fallbackId = `${project}-${path.basename(file, '.jsonl')}`;
    try {
      for await (const line of readLines(file)) {
        const record = parse(line);
        if (!record || typeof record !== 'object') continue;
        const ts = toMs(record.timestamp);
        if (!inRange(ts, from, to)) continue;
        const id = typeof record.sessionId === 'string' && record.sessionId ? record.sessionId : fallbackId;
        const parts = Array.isArray(record.message?.parts) ? record.message.parts : [];
        const usage = record.type === 'assistant' && record.usageMetadata && typeof record.usageMetadata === 'object' ? usageOf(record.usageMetadata) : null;
        const mark = usage
          ? JSON.stringify([id, record.timestamp, record.model, usage.in, usage.out - usage.extra, usage.cr, usage.extra])
          : JSON.stringify([id, record.timestamp, record.type, record.uuid]);
        if (seen.has(mark)) continue;
        seen.add(mark);

        let session = sessions.get(id);
        if (!session) sessions.set(id, (session = newSession('qwen-code', id)));
        if (!session.cwd && typeof record.cwd === 'string') session.cwd = record.cwd;
        if (!session.project) session.project = project;
        if (record.type === 'user') {
          const text = humanText(parts.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n'));
          if (text) recordPrompt(session, ts, text);
        } else if (record.type === 'assistant') {
          for (const part of parts) if (typeof part?.functionCall?.name === 'string') recordTool(session, part.functionCall.name, part.functionCall.args);
          if (usage && typeof record.model === 'string' && record.model) addTurn(session, { ts, model: record.model, usage });
        }
      }
    } catch {
      /* one unreadable chat does not stop the rest */
    }
  }
  return { sessions: [...sessions.values()].filter(finish), files: files.length, bytes };
}

export default { id: 'qwen-code', name: 'Qwen Code', verified: false, roots, scan };
