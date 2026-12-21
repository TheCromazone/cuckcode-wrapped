// Local git history for the folders the models worked in, plus account totals
// from the GitHub CLI when it is installed and signed in. Both are optional.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const run = (cmd, args, { timeout = 8000 } = {}) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout) =>
      resolve(error ? null : String(stdout)),
    );
  });

// Trailers and footers the coding agents leave on commits they helped write.
const AI_CREDIT = [
  ['Claude', /co-authored-by:[^\n]*(?:claude|anthropic)|generated with \[?claude code/i],
  ['Codex', /co-authored-by:[^\n]*(?:codex|openai|chatgpt)/i],
  ['Copilot', /co-authored-by:[^\n]*copilot/i],
  ['Gemini', /co-authored-by:[^\n]*(?:gemini|jules|antigravity)/i],
  ['Cursor', /co-authored-by:[^\n]*cursor/i],
  ['Aider', /co-authored-by:[^\n]*aider|^aider:/im],
  ['OpenCode', /co-authored-by:[^\n]*opencode/i],
  ['Amp', /co-authored-by:[^\n]*\bamp\b|ampcode\.com/i],
  ['Devin', /co-authored-by:[^\n]*devin/i],
];

/** Run `work` over `items`, a few at a time. Results keep the order of the items. */
async function pooled(items, work, size = 8) {
  const results = [];
  const queue = items.entries();
  await Promise.all(
    Array.from({ length: size }, async () => {
      for (const [index, item] of queue) results[index] = await work(item);
    }),
  );
  return results;
}

const RECORD = '\x1e';
const FIELD = '\x1f';

/** The repository a folder belongs to. A worktree resolves to its main checkout. */
async function repoRoot(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  const common = await run('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { timeout: 15000 });
  if (common && path.basename(common.trim()) === '.git') return path.dirname(common.trim());
  const top = await run('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { timeout: 15000 });
  return top ? top.trim() : null;
}

async function readRepo(root, { from, to }) {
  const email = ((await run('git', ['-C', root, 'config', 'user.email'], { timeout: 15000 })) || '').trim().toLowerCase();
  // No --stat: diffing large binary files can take minutes, and the story does not need line counts from git.
  const args = ['-C', root, 'log', '--all', '--no-merges', `--format=${RECORD}%aI${FIELD}%ae${FIELD}%s${FIELD}%B`];
  if (Number.isFinite(from)) args.push(`--since=${new Date(from).toISOString()}`);
  if (Number.isFinite(to)) args.push(`--until=${new Date(to).toISOString()}`);
  const out = await run('git', args, { timeout: 60000 });
  const repo = { root, commits: 0, ai: 0, by: {}, subjects: {}, late: 0 };
  if (!out) return repo;

  for (const chunk of out.split(RECORD)) {
    const [date, author, subject, body] = chunk.split(FIELD);
    if (!date || !subject) continue;
    const credit = AI_CREDIT.find(([, pattern]) => pattern.test(body || ''))?.[0];
    // In shared repos, count only the person's own commits and the ones an agent signed.
    if (email && author.toLowerCase() !== email && !credit) continue;
    repo.commits++;
    if (credit) {
      repo.ai++;
      repo.by[credit] = (repo.by[credit] || 0) + 1;
    }
    if (new Date(date).getHours() < 5) repo.late++;
    const key = subject.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 60);
    repo.subjects[key] = (repo.subjects[key] || 0) + 1;
  }
  return repo;
}

/** `dirs` are working directories seen in sessions. Returns one entry per repository. */
export async function scanGit(dirs, { from, to, onProgress = () => {} } = {}) {
  if ((await run('git', ['--version'], { timeout: 4000 })) === null) return { available: false, repos: [], byDir: {} };
  const found = await pooled(dirs, repoRoot);
  const byDir = Object.fromEntries(dirs.map((dir, index) => [dir, found[index]]));
  const roots = [...new Set(found.filter(Boolean))];
  let done = 0;
  const repos = await pooled(roots, async (root) => {
    const repo = await readRepo(root, { from, to });
    onProgress(++done, roots.length);
    return repo;
  });
  return { available: true, repos, byDir };
}

const GITHUB_QUERY = `query($from: DateTime!, $to: DateTime!) {
  viewer {
    login
    contributionsCollection(from: $from, to: $to) {
      totalCommitContributions
      totalPullRequestContributions
      contributionCalendar { totalContributions }
    }
    repositories(first: 100, ownerAffiliations: OWNER, orderBy: { field: CREATED_AT, direction: DESC }) {
      totalCount
      nodes { createdAt stargazerCount isFork }
    }
  }
}`;

/** Account totals through the `gh` CLI. Returns null when gh is missing or signed out. */
export async function scanGitHub({ from, to } = {}) {
  const now = Date.now();
  const end = Math.min(Number.isFinite(to) ? to : now, now);
  // GitHub only answers for spans of up to one year.
  const start = Math.max(Number.isFinite(from) ? from : -Infinity, end - 365 * 24 * 3600 * 1000);
  const out = await run(
    'gh',
    ['api', 'graphql', '-f', `query=${GITHUB_QUERY}`, '-f', `from=${new Date(start).toISOString()}`, '-f', `to=${new Date(end).toISOString()}`],
    { timeout: 12000 },
  );
  if (!out) return null;
  try {
    const viewer = JSON.parse(out).data.viewer;
    const repos = viewer.repositories.nodes.filter((repo) => !repo.isFork);
    const created = repos.filter((repo) => Date.parse(repo.createdAt) >= start && Date.parse(repo.createdAt) < end);
    return {
      login: viewer.login,
      contributions: viewer.contributionsCollection.contributionCalendar.totalContributions,
      commits: viewer.contributionsCollection.totalCommitContributions,
      pullRequests: viewer.contributionsCollection.totalPullRequestContributions,
      repos: viewer.repositories.totalCount,
      created: created.length,
      createdUnstarred: created.filter((repo) => repo.stargazerCount === 0).length,
      stars: repos.reduce((sum, repo) => sum + repo.stargazerCount, 0),
    };
  } catch {
    return null;
  }
}
