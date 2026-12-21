// Harnesses prune old logs (Claude Code keeps about a month by default).
// The archive keeps each session's summary, never its text beyond the
// opening line, so a later scan can still count sessions whose files are gone.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const VERSION = 2;

export const archiveDir = () => process.env.CUCKCODE_WRAPPED_HOME || path.join(os.homedir(), '.cuckcode-wrapped');

/** Returns the live sessions plus any archived ones that are no longer on disk. */
export function mergeArchive(sessions, { dir = archiveDir(), label }) {
  const file = path.join(dir, `archive-${label}.json`);
  let stored = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.version === VERSION && parsed.sessions) stored = parsed.sessions;
  } catch {
    /* first run, or unreadable: start fresh */
  }
  const live = new Set(sessions.map((session) => session.id));
  const merged = [...sessions];
  let recovered = 0;
  for (const [id, session] of Object.entries(stored)) {
    if (live.has(id)) continue;
    merged.push({ ...session, archived: true });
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
