// One scan, start to finish: read every harness, fold in the archive, look at
// git and the local model hoard, then write the story.

import fs from 'node:fs';
import { mergeArchive } from './archive.mjs';
import { demoContext, demoSessions } from './demo.mjs';
import { scanGit, scanGitHub } from './git.mjs';
import { scanLocal } from './local.mjs';
import { priceSource } from './pricing.mjs';
import { scanAll } from './sources/index.mjs';
import { aggregate } from './stats.mjs';
import { buildStory } from './story.mjs';

export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** A calendar year in local time, or everything. */
export function rangeOf({ year, all } = {}) {
  if (all) return { from: -Infinity, to: Infinity, label: 'all' };
  const y = Number.isInteger(year) ? year : new Date().getFullYear();
  return { from: new Date(y, 0, 1).getTime(), to: new Date(y + 1, 0, 1).getTime(), label: String(y) };
}

/**
 * Options: { year, all, demo, git, github, archive, onProgress }.
 * `onProgress({ step, done, total })` is called with a short human label.
 */
export async function buildWrapped(options = {}) {
  const { demo = false, git: useGit = true, github: useGitHub = true, archive = true, onProgress = () => {} } = options;
  const { from, to, label } = rangeOf(options);
  let sessions;
  let context;

  if (demo) {
    sessions = demoSessions(label);
    context = demoContext(sessions);
  } else {
    const asked = useGitHub ? scanGitHub({ from, to }) : null; // needs nothing from the logs, so it runs beside them
    const found = await scanAll({
      from,
      to,
      onProgress: ({ name, done, total }) => onProgress({ step: `Reading ${name}`, done, total }),
    });
    sessions = found.sessions;
    if (archive) sessions = mergeArchive(sessions, { label }).sessions;
    const dirs = [...new Set(sessions.map((session) => session.cwd).filter(Boolean))];
    onProgress({ step: 'Reading git history', done: 0, total: 0 });
    const git = useGit ? await scanGit(dirs, { from, to, onProgress: (done, total) => onProgress({ step: 'Reading git history', done, total }) }) : null;
    onProgress({ step: 'Asking GitHub', done: 0, total: 0 });
    const github = await asked;
    onProgress({ step: 'Counting local models', done: 0, total: 0 });
    context = { git, github, local: scanLocal(dirs), sources: found.sources };
  }

  onProgress({ step: 'Writing it up', done: 0, total: 0 });
  const stats = aggregate(sessions, { ...context, label });
  const story = buildStory(stats, { label, demo });
  return {
    meta: {
      version: VERSION,
      label,
      demo,
      generatedAt: new Date().toISOString(),
      sessions: stats.sessions,
      recovered: stats.recovered,
      sources: stats.sources.map(({ id, name, verified, files, sessions: count, dirs, error }) => ({ id, name, verified, files, sessions: count, found: dirs.length > 0, error })),
      prices: priceSource(),
    },
    edition: story.edition,
    pages: stats.sessions ? story.pages : [],
    stats,
  };
}
