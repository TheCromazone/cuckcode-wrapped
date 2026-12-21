// Small read-only file helpers shared by the sources.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

export const home = () => os.homedir();

/** Directories named by a comma-separated env var, e.g. CODEX_HOME. */
export function envDirs(name) {
  return (process.env[name] || '')
    .split(',')
    .map((dir) => dir.trim())
    .filter(Boolean);
}

export function existing(dirs) {
  const out = [];
  for (const dir of dirs) {
    try {
      if (dir && fs.statSync(dir).isDirectory() && !out.includes(dir)) out.push(dir);
    } catch {
      /* not there */
    }
  }
  return out;
}

/** Every file under `dir` whose name passes `test`, as { file, size }. */
export function walk(dir, test, { depth = 12, skip } = {}) {
  const files = [];
  const visit = (current, left) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (left > 0 && !(skip && skip.test(entry.name))) visit(full, left - 1);
      } else if (test(entry.name, full)) {
        try {
          files.push({ file: full, size: fs.statSync(full).size });
        } catch {
          /* removed while we were looking */
        }
      }
    }
  };
  visit(dir, depth);
  return files;
}

/** Async iterator over the lines of a text file. Unreadable files yield nothing. */
export async function* readLines(file) {
  let stream;
  try {
    stream = fs.createReadStream(file, { encoding: 'utf8' });
  } catch {
    return;
  }
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) yield line;
  } catch {
    /* truncated or vanished: keep what we have */
  } finally {
    // Wait for the handle to really close: on Windows an open file cannot be moved or deleted.
    lines.close();
    if (!stream.closed) await new Promise((resolve) => stream.once('close', resolve).destroy());
  }
}

export function parse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

export function readJson(file, maxBytes = 256 * 1024 * 1024) {
  try {
    if (fs.statSync(file).size > maxBytes) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

let sqlite;
/**
 * Open a SQLite file read-only. Returns null when this Node has no node:sqlite
 * (before 22.5) or the file cannot be opened; callers treat that as "no data".
 */
export async function openSqlite(file) {
  if (sqlite === undefined) {
    try {
      sqlite = (await import('node:sqlite')).DatabaseSync;
    } catch {
      sqlite = null;
    }
  }
  if (!sqlite) return null;
  try {
    return new sqlite(file, { readOnly: true });
  } catch {
    return null;
  }
}

export const hasSqlite = async () => {
  await openSqlite('');
  return Boolean(sqlite);
};

/** Rows of a query, or [] when the table or column is not there. */
export function rows(db, sql, ...params) {
  try {
    return db.prepare(sql).all(...params);
  } catch {
    return [];
  }
}

export function tables(db) {
  return new Set(rows(db, "select name from sqlite_master where type = 'table'").map((row) => row.name));
}
