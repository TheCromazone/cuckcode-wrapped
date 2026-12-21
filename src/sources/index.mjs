// Every harness we know how to read. Each source is optional: a tool that is
// not installed contributes nothing, and a reader that fails is reported, not fatal.

import amp from './amp.mjs';
import antigravity from './antigravity.mjs';
import claude from './claude.mjs';
import cline from './cline.mjs';
import codex from './codex.mjs';
import copilot from './copilot.mjs';
import gemini from './gemini.mjs';
import goose from './goose.mjs';
import opencode from './opencode.mjs';
import pi from './pi.mjs';
import qwen from './qwen.mjs';

export const SOURCES = [claude, codex, gemini, opencode, antigravity, copilot, cline, pi, qwen, amp, goose];

const NAMES = { 'roo-code': 'Roo Code', 'kilo-code': 'Kilo Code', demo: 'Demo' };
for (const source of SOURCES) NAMES[source.id] = source.name;

export const harnessName = (id) => NAMES[id] || String(id || 'Unknown harness');

/**
 * Run every source. `onProgress({ source, name, done, total })` fires per file.
 * Returns { sessions, sources } where `sources` says what each reader found.
 */
export async function scanAll({ from = -Infinity, to = Infinity, onProgress = () => {}, only, readers = SOURCES } = {}) {
  const sessions = [];
  const sources = [];
  for (const source of readers) {
    if (only && !only.includes(source.id)) continue;
    const report = { id: source.id, name: source.name, verified: Boolean(source.verified), dirs: [], files: 0, bytes: 0, sessions: 0 };
    try {
      report.dirs = source.roots();
      if (report.dirs.length) {
        onProgress({ source: source.id, name: source.name, done: 0, total: 0 });
        const found = await source.scan({
          dirs: report.dirs,
          from,
          to,
          onProgress: (done, total) => onProgress({ source: source.id, name: source.name, done, total }),
        });
        report.files = found.files;
        report.bytes = found.bytes;
        report.sessions = found.sessions.length;
        sessions.push(...found.sessions);
      }
    } catch (error) {
      report.error = String(error?.message || error).slice(0, 200);
    }
    sources.push(report);
  }
  return { sessions, sources };
}
