// Goose: sessions.db (SQLite) under ~/.local/share/goose/sessions and its other
// homes, one running-total row per session. Built from published format notes,
// not checked against real data.

import fs from 'node:fs';
import path from 'node:path';
import { envDirs, existing, home, openSqlite, rows } from '../fsutil.mjs';
import { addTurn, finish, inRange, newSession, recordPrompt, toMs } from '../session.mjs';

const count = (value) => (Number(value) > 0 ? Number(value) : 0);

function roots() {
  return existing([
    ...envDirs('GOOSE_PATH_ROOT').map((dir) => path.join(dir, 'data', 'sessions')),
    path.join(home(), '.local', 'share', 'goose', 'sessions'),
    path.join(home(), 'Library', 'Application Support', 'goose', 'sessions'),
    path.join(home(), '.local', 'share', 'Block', 'goose', 'sessions'),
  ]);
}

function modelOf(config) {
  try {
    const name = JSON.parse(config)?.model_name;
    return typeof name === 'string' && name ? name : 'unknown';
  } catch {
    return 'unknown';
  }
}

function readDb(db, { sessions, from, to }) {
  for (const row of rows(db, 'select * from sessions')) {
    const id = row.id == null ? '' : String(row.id);
    const ts = toMs(typeof row.created_at === 'bigint' ? Number(row.created_at) : row.created_at);
    if (!id || sessions.has(id) || !inRange(ts, from, to)) continue;
    const pick = (name) => count(row[`accumulated_${name}`]) || count(row[name]);
    const [input, output, total] = ['input_tokens', 'output_tokens', 'total_tokens'].map(pick);
    if (input + output + total === 0) continue;
    const session = newSession('goose', id);
    if (typeof row.working_dir === 'string') session.cwd = row.working_dir;
    const title = row.name ?? row.description;
    if (typeof title === 'string') session.title = title.slice(0, 120);
    // The row has no cache or reasoning split; what the total holds beyond input and output is counted as input.
    const usage = { in: input + Math.max(0, total - input - output), out: output };
    addTurn(session, { ts, model: modelOf(row.model_config_json), provider: row.provider_name || '', usage });
    sessions.set(id, session);
  }
  // Message text is not read, only the fact that the person sent something.
  const sent = `select session_id, created_timestamp from messages where role = 'user' and content_json like '%"type":"text"%'`;
  for (const row of rows(db, sent)) {
    const session = sessions.get(String(row.session_id));
    const ts = toMs(typeof row.created_timestamp === 'bigint' ? Number(row.created_timestamp) : row.created_timestamp);
    if (session && inRange(ts, from, to)) recordPrompt(session, ts, null);
  }
}

async function scan({ dirs = roots(), from = -Infinity, to = Infinity, onProgress = () => {} } = {}) {
  const ctx = { sessions: new Map(), from, to };
  let files = 0;
  let bytes = 0;
  for (let index = 0; index < dirs.length; index++) {
    onProgress(index, dirs.length);
    const file = path.join(dirs[index], 'sessions.db');
    let db = null;
    try {
      bytes += fs.statSync(file).size;
      files++;
      db = await openSqlite(file);
      if (db) readDb(db, ctx);
    } catch {
      /* no database here, or one we cannot read */
    } finally {
      db?.close();
    }
  }
  return { sessions: [...ctx.sessions.values()].filter(finish), files, bytes };
}

export default { id: 'goose', name: 'Goose', verified: false, roots, scan };
