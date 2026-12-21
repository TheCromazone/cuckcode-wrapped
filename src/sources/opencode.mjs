// OpenCode: ~/.local/share/opencode/opencode.db (SQLite, two schema generations)
// plus the older storage/message/<session>/<message>.json files. Built from
// published format notes, not checked against real data.

import fs from 'node:fs';
import path from 'node:path';
import { envDirs, existing, home, openSqlite, readJson, rows, tables, walk } from '../fsutil.mjs';
import { addTurn, finish, humanText, inRange, newSession, recordPrompt, recordTool, toMs } from '../session.mjs';

const count = (value) => (Number(value) > 0 ? Number(value) : 0);
const json = (value) => {
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) return value;
  try {
    return JSON.parse(typeof value === 'string' ? value : Buffer.from(value).toString('utf8'));
  } catch {
    return null;
  }
};
const lazy = (load) => {
  let value;
  return () => (value ||= load());
};

function roots() {
  const named = envDirs('OPENCODE_DATA_DIR');
  const share = process.env.XDG_DATA_HOME || path.join(home(), '.local', 'share');
  return existing(named.length ? named : [path.join(share, 'opencode')]);
}

function sessionFor(ctx, id) {
  let session = ctx.sessions.get(id);
  if (!session) ctx.sessions.set(id, (session = newSession('opencode', id)));
  return session;
}

/** One stored message from any layout. `parts` loads its text and tool parts only if they are needed. */
function readMessage(ctx, id, sessionId, data, created, parts, kind) {
  if (!data || typeof data !== 'object' || !id || !sessionId || ctx.seen.has(id)) return;
  ctx.seen.add(id);
  ctx.withMessages.add(sessionId);
  const ts = toMs(data.time?.created ?? created);
  if (!(ts > 0) || !inRange(ts, ctx.from, ctx.to)) return;
  const session = sessionFor(ctx, sessionId);
  if (!session.cwd && typeof data.path?.cwd === 'string') session.cwd = data.path.cwd;

  if ((kind || data.role) === 'user') {
    const texts = parts().filter((part) => part?.type === 'text' && typeof part.text === 'string' && !part.synthetic);
    const text = humanText(texts.map((part) => part.text).join('\n'));
    if (text || !texts.length) recordPrompt(session, ts, text || null);
    return;
  }
  const model = data.modelID ?? data.model?.id ?? data.model?.modelID;
  const provider = data.providerID ?? data.model?.providerID;
  const tokens = data.tokens;
  if (!tokens || typeof tokens !== 'object' || typeof model !== 'string' || typeof provider !== 'string') return;
  // These rows mirror Claude Code sessions, which the Claude Code source already counts.
  if (provider === 'claude-agent') return void ctx.mirrored.add(sessionId);
  const reasoning = count(tokens.reasoning);
  const usage = {
    in: count(tokens.input),
    out: count(tokens.output) + reasoning,
    cr: count(tokens.cache?.read),
    cw: count(tokens.cache?.write),
    think: reasoning,
  };
  if (usage.in + usage.out + usage.cr + usage.cw === 0) return;
  addTurn(session, { ts, model, provider, usage, reported: count(data.cost) });
  if (kind === 'compaction') session.compactions++;
  for (const part of parts()) if (part?.type === 'tool' && typeof part.tool === 'string') recordTool(session, part.tool, part.state?.input);
}

/** Forks copy the parent's rows and keep their seq; rows at or below the cutoff were already counted there. */
function forkCutoffs(db) {
  const cutoffs = new Map();
  const forks = 'select id, fork_session_id, fork_boundary from session_v2 where fork_session_id is not null and fork_boundary is not null';
  for (const fork of rows(db, forks)) {
    const boundary = json(fork.fork_boundary);
    if (!fork.id || !fork.fork_session_id || typeof boundary?.messageID !== 'string') continue;
    const parent = fork.fork_session_id;
    const at = rows(db, 'select seq from session_message where session_id = ? and id = ? limit 1', parent, boundary.messageID)[0]?.seq;
    if (at == null) continue;
    if (boundary.type === 'through') cutoffs.set(fork.id, at);
    else if (boundary.type === 'before') {
      const last = rows(db, 'select max(seq) as seq from session_message where session_id = ? and seq < ?', parent, at)[0]?.seq;
      if (last != null) cutoffs.set(fork.id, last);
    }
  }
  return cutoffs;
}

async function readDb(ctx, file) {
  const db = await openSqlite(file);
  if (!db) return;
  try {
    const has = tables(db);
    const partsOf = (table, order) => (id) => () =>
      has.has(table) ? rows(db, `select data from ${table} where message_id = ?${order}`, id).map((row) => json(row.data)) : [];
    for (const table of ['session', 'session_v2']) {
      if (!has.has(table)) continue;
      for (const row of rows(db, `select * from ${table}`)) {
        ctx.info.set(row.id, { cwd: row.directory, title: row.title });
        if (table === 'session_v2') ctx.counters.push(row);
      }
    }
    if (has.has('message')) {
      const parts = partsOf('part', '');
      for (const row of rows(db, 'select id, session_id, time_created, data from message')) {
        const data = json(row.data);
        readMessage(ctx, row.id ?? data?.id, row.session_id ?? data?.sessionID, data, row.time_created, lazy(parts(row.id)));
      }
    }
    if (has.has('session_message')) {
      const cutoffs = forkCutoffs(db);
      const parts = partsOf('session_part', ' order by ordinal');
      for (const row of rows(db, "select * from session_message where type in ('assistant', 'compaction', 'user')")) {
        ctx.withMessages.add(row.session_id);
        if (cutoffs.has(row.session_id) && row.seq <= cutoffs.get(row.session_id)) continue;
        const data = json(row.data);
        if (row.type === 'compaction' && data?.status !== 'completed') continue;
        readMessage(ctx, row.id, row.session_id, data, row.time_created, lazy(parts(row.id)), row.type);
      }
    }
  } finally {
    db.close();
  }
}

function readLegacy(ctx, dir, file) {
  const stem = path.basename(file, '.json');
  if (ctx.seen.has(stem)) return; // the database copy wins
  const data = readJson(file, 8 * 1024 * 1024);
  const parts = lazy(() =>
    walk(path.join(dir, 'storage', 'part', stem), (name) => name.endsWith('.json'), { depth: 0 }).map((part) => readJson(part.file, 1024 * 1024)),
  );
  readMessage(ctx, data?.id ?? stem, data?.sessionID ?? path.basename(path.dirname(file)), data, undefined, parts);
}

/** A session with no message rows still has running totals on its session_v2 row. */
function readCounters(ctx, row) {
  const mark = `session:${row.id}`;
  if (!row.id || ctx.withMessages.has(row.id) || ctx.seen.has(mark)) return;
  ctx.seen.add(mark);
  const ts = toMs(Number(row.time_created));
  const reasoning = count(row.tokens_reasoning);
  const usage = {
    in: count(row.tokens_input),
    out: count(row.tokens_output) + reasoning,
    cr: count(row.tokens_cache_read),
    cw: count(row.tokens_cache_write),
    think: reasoning,
  };
  const model = json(row.model);
  if (!inRange(ts, ctx.from, ctx.to) || usage.in + usage.out + usage.cr + usage.cw === 0 || model?.providerID === 'claude-agent') return;
  const name = typeof model?.id === 'string' && model.id ? model.id : 'unknown';
  addTurn(sessionFor(ctx, row.id), { ts, model: name, provider: model?.providerID || '', usage, reported: count(row.cost) });
}

async function scan({ dirs = roots(), from = -Infinity, to = Infinity, onProgress = () => {} } = {}) {
  const ctx = { sessions: new Map(), seen: new Set(), withMessages: new Set(), mirrored: new Set(), info: new Map(), counters: [], from, to };
  const dbs = [];
  const legacy = [];
  for (const dir of dirs) {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((name) => /^opencode(?:-[\w.-]+)?\.db$/.test(name)).sort();
    } catch {
      /* unreadable folder */
    }
    const name = names.includes('opencode.db') ? 'opencode.db' : names[0];
    if (name) dbs.push({ file: path.join(dir, name), dir, db: true });
    legacy.push(...walk(path.join(dir, 'storage', 'message'), (file) => file.endsWith('.json')).map((entry) => ({ ...entry, dir })));
    for (const { file } of walk(path.join(dir, 'storage', 'session'), (entry) => entry.endsWith('.json'))) {
      const info = readJson(file, 1024 * 1024);
      if (info?.id && !ctx.info.has(info.id)) ctx.info.set(info.id, { cwd: info.directory, title: info.title });
    }
  }
  const units = [...dbs, ...legacy]; // every database before any loose file, so the database copy of a message wins
  let bytes = 0;
  for (let index = 0; index < units.length; index++) {
    onProgress(index, units.length);
    const unit = units[index];
    try {
      bytes += unit.size ?? fs.statSync(unit.file).size;
      if (unit.db) await readDb(ctx, unit.file);
      else readLegacy(ctx, unit.dir, unit.file);
    } catch {
      /* one unreadable store does not stop the rest */
    }
  }
  for (const row of ctx.counters) readCounters(ctx, row);

  const sessions = [];
  for (const [id, session] of ctx.sessions) {
    const info = ctx.info.get(id);
    if (!session.cwd && typeof info?.cwd === 'string') session.cwd = info.cwd;
    if (typeof info?.title === 'string') session.title = info.title.slice(0, 120);
    const onlyMirrored = ctx.mirrored.has(id) && session.turns + session.sideTurns === 0;
    if (!onlyMirrored && finish(session)) sessions.push(session);
  }
  return { sessions, files: units.length, bytes };
}

export default { id: 'opencode', name: 'OpenCode', verified: false, roots, scan };
