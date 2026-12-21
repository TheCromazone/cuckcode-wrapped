// Harnesses prune old logs (Claude Code keeps about a month by default).
// The archive keeps each session's summary, never its text beyond the
// opening line, so a later scan can still count sessions whose files are gone.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { costOf } from './pricing.mjs';

const VERSION = 2;

export const archiveDir = () => process.env.CUCKCODE_WRAPPED_HOME || path.join(os.homedir(), '.cuckcode-wrapped');

/** Stored sessions by id; null when the file is damaged or from another version. Throws when it cannot be read at all. */
function load(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  try {
    const parsed = JSON.parse(text);
    if (parsed?.version === VERSION && parsed.sessions) return parsed.sessions;
  } catch {
    /* damaged */
  }
  return null;
}

/**
 * A model newer than the price list is saved at zero. Its logs may be gone by
 * the time the price is known, so the tokens in the summary are priced instead.
 */
function reprice(session) {
  let added = 0;
  for (const [id, model] of Object.entries(session.models || {})) {
    if (model.cost) continue;
    // ponytail: totals, not single calls, so fast mode is missed. `long: false` because a sum is not one long prompt.
    model.cost = costOf(id, model, { provider: model.p, long: false });
    added += model.cost;
  }
  if (!added) return session;
  session.cost += added;
  const days = Object.values(session.days || {});
  const tokens = days.reduce((sum, day) => sum + day.tok, 0);
  if (tokens) for (const day of days) day.cost += (added * day.tok) / tokens;
  return session;
}

/** Returns the live sessions plus any archived ones that are no longer on disk. */
export function mergeArchive(sessions, { dir = archiveDir(), label }) {
  const file = path.join(dir, `archive-${label}.json`);
  let stored;
  try {
    stored = load(file);
  } catch {
    return { sessions: [...sessions], recovered: 0 }; // locked for now: leave it alone, the next scan will find it
  }
  if (!stored) {
    // Damaged, or written by another version. It may be the only copy of those sessions: set it aside.
    try {
      fs.renameSync(file, `${file}.${Date.now()}.bak`);
    } catch {
      /* could not move it: the write below fails the same way */
    }
    stored = {};
  }
  if (label === 'all' && fs.existsSync(dir)) {
    // ponytail: a session can be in several files. The fullest copy wins, so one that ran over New Year loses its shorter half.
    const years = fs.readdirSync(dir).filter((name) => /^archive-\d{4}\.json$/.test(name)).sort();
    for (const name of years) {
      let year = null;
      try {
        year = load(path.join(dir, name));
      } catch {
        /* locked for now */
      }
      for (const [id, session] of Object.entries(year || {})) if (!(stored[id]?.turns >= session.turns)) stored[id] = session;
    }
  }
  const live = new Set(sessions.map((session) => session.id));
  const merged = [...sessions];
  let recovered = 0;
  for (const [id, session] of Object.entries(stored)) {
    if (live.has(id)) continue;
    merged.push({ ...reprice(session), archived: true });
    recovered++;
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    const next = Object.fromEntries(merged.map(({ archived, ...session }) => [session.id, session]));
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, savedAt: new Date().toISOString(), sessions: next }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    /* read-only home: the scan still works, it just will not remember */
  }
  return { sessions: merged, recovered };
}
