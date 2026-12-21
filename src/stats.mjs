// Turns a pile of session summaries into the numbers the story is told from.
// Pure: no file access, no clock, so the same sessions always give the same stats.

import os from 'node:os';
import path from 'node:path';
import { isLocal, isOpenWeights, modelName, modelTier, priceFor, vendorOf } from './pricing.mjs';
import { harnessName } from './sources/index.mjs';

const WORKTREE = /[\\/]\.(?:claude|codex|cursor|gemini)[\\/]worktrees[\\/].*$/;
const SCRATCH = /scratch-workspaces|[\\/]te?mp(?:[\\/]|$)|^\/(?:private\/)?var\/folders\/|[\\/]AppData[\\/]Local[\\/]Temp/i;
const HASH_NAME = /^[0-9a-f]{16,}$/i;

const add = (target, source) => {
  for (const [key, value] of Object.entries(source || {})) target[key] = (target[key] || 0) + value;
};
const ranked = (counts, limit = Infinity) =>
  Object.entries(counts)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, n]) => ({ name, n }));
const share = (part, whole) => (whole > 0 ? part / whole : 0);

function projectOf(session, byDir, homeDir) {
  if (!session.cwd) {
    const name = session.project;
    return name && !HASH_NAME.test(name) ? { key: `${session.harness}:${name}`, name, dir: '' } : null;
  }
  const cwd = session.cwd.replace(WORKTREE, '');
  const root = byDir[session.cwd] || byDir[cwd] || cwd;
  if (SCRATCH.test(root)) return { key: 'scratch', name: 'scratch folders', dir: '', scratch: true };
  if (root === homeDir) return { key: root, name: 'your home folder', dir: root, scratch: true };
  return { key: root, name: path.basename(root) || root, dir: root };
}

function medianOf(histogram) {
  const entries = Object.entries(histogram)
    .map(([value, n]) => [Number(value), n])
    .sort((a, b) => a[0] - b[0]);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  let seen = 0;
  for (const [value, n] of entries) {
    seen += n;
    if (seen * 2 >= total) return value;
  }
  return 0;
}

function longestStreak(dayKeys) {
  const days = [...dayKeys].sort();
  let best = 0;
  let run = 0;
  let previous = NaN;
  for (const key of days) {
    const [y, m, d] = key.split('-').map(Number);
    const stamp = Date.UTC(y, m - 1, d) / 86_400_000;
    run = stamp - previous === 1 ? run + 1 : 1;
    if (run > best) best = run;
    previous = stamp;
  }
  return best;
}

/**
 * `context` carries what was found outside the transcripts:
 * { git, github, local, sources, label, homeDir }.
 */
export function aggregate(sessions, context = {}) {
  const { git = null, github = null, local = null, sources = [], label = '', homeDir = os.homedir() } = context;
  const byDir = git?.byDir || {};

  const tokens = { in: 0, out: 0, cr: 0, cw: 0, think: 0, total: 0 };
  const models = new Map();
  const harnesses = new Map();
  const projects = new Map();
  const days = {};
  const hours = new Array(24).fill(0);
  const dow = new Array(7).fill(0);
  const tools = {};
  const effort = {};
  const tells = {};
  const slash = {};
  const lens = {};
  const perm = { user: 0, classifier: 0, rule: 0, denied: 0 };
  const shell = { n: 0, rmrf: 0, force: 0, sudo: 0, reset: 0, noverify: 0 };
  const n = {
    cost: 0, turns: 0, sideTurns: 0, prompts: 0, typed: 0, words: 0, activeMs: 0, shouting: 0, startsNo: 0, questions: 0,
    interrupts: 0, compactions: 0, dropped: 0, apiErrors: 0, toolErrors: 0, refusals: 0, thinkMs: 0, added: 0, removed: 0,
    prs: 0, web: 0, recovered: 0, longestPrompt: 0,
  };
  let first = Infinity;
  let last = 0;
  let longest = null;

  for (const session of sessions) {
    let sessionTokens = 0;
    for (const [id, m] of Object.entries(session.models || {})) {
      const count = m.in + m.out + m.cr + m.cw5 + m.cw1;
      sessionTokens += count;
      tokens.in += m.in;
      tokens.out += m.out;
      tokens.cr += m.cr;
      tokens.cw += m.cw5 + m.cw1;
      tokens.think += m.think;
      n.web += m.web || 0;
      const name = modelName(id);
      let entry = models.get(name);
      if (!entry) {
        entry = {
          id, name, vendor: vendorOf(id, m.p), tier: modelTier(id, m.p), local: isLocal(id, m.p), open: isOpenWeights(id, m.p),
          priced: Boolean(priceFor(id, m.p)), tokens: 0, out: 0, cost: 0, turns: 0,
        };
        models.set(name, entry);
      }
      entry.tokens += count;
      entry.out += m.out;
      entry.cost += m.cost;
      entry.turns += m.turns;
    }

    let harness = harnesses.get(session.harness);
    if (!harness) {
      harness = { id: session.harness, name: harnessName(session.harness), sessions: 0, tokens: 0, cost: 0, turns: 0, prompts: 0, activeMs: 0 };
      harnesses.set(session.harness, harness);
    }
    harness.sessions++;
    harness.tokens += sessionTokens;
    harness.cost += session.cost;
    harness.turns += session.turns + session.sideTurns;
    harness.prompts += session.prompts;
    harness.activeMs += session.activeMs;

    const where = projectOf(session, byDir, homeDir);
    if (where) {
      let project = projects.get(where.key);
      if (!project) {
        project = { ...where, sessions: 0, tokens: 0, cost: 0, activeMs: 0, prompts: 0, harnesses: [], commits: 0, aiCommits: 0 };
        projects.set(where.key, project);
      }
      project.sessions++;
      project.tokens += sessionTokens;
      project.cost += session.cost;
      project.activeMs += session.activeMs;
      project.prompts += session.prompts;
      if (!project.harnesses.includes(harness.name)) project.harnesses.push(harness.name);
    }

    for (const [day, bucket] of Object.entries(session.days || {})) {
      const total = (days[day] ||= { tok: 0, cost: 0, prompts: 0 });
      total.tok += bucket.tok;
      total.cost += bucket.cost;
      total.prompts += bucket.prompts;
    }
    session.hours?.forEach((count, hour) => (hours[hour] += count));
    session.dow?.forEach((count, day) => (dow[day] += count));
    add(tools, session.tools);
    add(effort, session.effort);
    add(tells, session.tells);
    add(slash, session.slash);
    add(lens, session.lens);
    add(perm, session.perm);
    add(shell, session.shell);
    for (const key of Object.keys(n)) if (key in session && key !== 'prs') n[key] += session[key] || 0;
    n.prs += session.prs?.length || 0;
    if (session.archived) n.recovered++;
    if (session.longest > n.longestPrompt) n.longestPrompt = session.longest;
    if (session.first && session.first < first) first = session.first;
    if (session.last > last) last = session.last;
    if (!longest || session.activeMs > longest.activeMs) {
      longest = {
        activeMs: session.activeMs, title: session.title || '', firstPrompt: session.firstPrompt || '', harness: harness.name,
        turns: session.turns + session.sideTurns, cost: session.cost, project: where && !where.scratch ? where.name : '',
      };
    }
  }
  tokens.total = tokens.in + tokens.out + tokens.cr + tokens.cw;

  const modelList = [...models.values()].sort((a, b) => b.tokens - a.tokens);
  for (const model of modelList) model.share = share(model.tokens, tokens.total);
  const vendors = new Map();
  for (const model of modelList) {
    const vendor = vendors.get(model.vendor) || { name: model.vendor, tokens: 0, cost: 0, models: 0 };
    vendor.tokens += model.tokens;
    vendor.cost += model.cost;
    vendor.models++;
    vendors.set(model.vendor, vendor);
  }
  const vendorList = [...vendors.values()].sort((a, b) => b.tokens - a.tokens);
  for (const vendor of vendorList) vendor.share = share(vendor.tokens, tokens.total);
  const harnessList = [...harnesses.values()].sort((a, b) => b.tokens - a.tokens || b.sessions - a.sessions);
  for (const harness of harnessList) harness.share = share(harness.tokens, tokens.total);

  const repos = git?.repos || [];
  for (const repo of repos) {
    const project = projects.get(repo.root);
    if (project) {
      project.commits = repo.commits;
      project.aiCommits = repo.ai;
    }
  }
  const real = [...projects.values()].filter((project) => !project.scratch);
  const projectList = real.sort((a, b) => b.tokens - a.tokens);
  const scratch = [...projects.values()].filter((project) => project.scratch).reduce((sum, project) => sum + project.sessions, 0);

  const dayList = Object.entries(days).sort((a, b) => b[1].tok - a[1].tok);
  const night = hours.slice(22).reduce((a, b) => a + b, 0) + hours.slice(0, 5).reduce((a, b) => a + b, 0);
  const toolCalls = Object.values(tools).reduce((a, b) => a + b, 0);
  const effortTotal = Object.values(effort).reduce((a, b) => a + b, 0);
  const topEffort = ranked(effort, 1)[0];
  const permTotal = perm.user + perm.classifier + perm.rule + perm.denied;
  const subjects = {};
  const credited = {};
  for (const repo of repos) {
    add(subjects, repo.subjects);
    add(credited, repo.by);
  }
  const commits = repos.reduce((sum, repo) => sum + repo.commits, 0);
  const aiCommits = repos.reduce((sum, repo) => sum + repo.ai, 0);
  const repeated = ranked(subjects, 1)[0];
  const localModels = modelList.filter((model) => model.local);

  return {
    label,
    range: { first: Number.isFinite(first) ? first : 0, last },
    sessions: sessions.length,
    recovered: n.recovered,
    tokens,
    cost: n.cost,
    unpriced: modelList.filter((model) => !model.priced && model.tokens > 0).map((model) => model.name),
    cacheShare: share(tokens.cr, tokens.total),
    turns: n.turns,
    sideTurns: n.sideTurns,
    activeMs: n.activeMs,
    models: modelList.slice(0, 12),
    modelCount: modelList.length,
    vendors: vendorList,
    harnesses: harnessList,
    flagshipShare: share(modelList.filter((model) => model.tier === 'flagship').reduce((sum, model) => sum + model.tokens, 0), tokens.total),
    openShare: share(modelList.filter((model) => model.open).reduce((sum, model) => sum + model.tokens, 0), tokens.total),
    localTokens: localModels.reduce((sum, model) => sum + model.tokens, 0),
    effort: topEffort ? { name: topEffort.name, share: share(topEffort.n, effortTotal) } : null,
    thinkMs: n.thinkMs,
    tools: ranked(tools, 8),
    toolCalls,
    toolsPerPrompt: share(toolCalls, n.prompts),
    shell,
    perm: { ...perm, total: permTotal, yes: share(permTotal - perm.denied, permTotal), byHand: perm.user },
    prompts: n.prompts,
    typed: n.typed,
    words: n.words,
    medianWords: medianOf(lens),
    longestPrompt: n.longestPrompt,
    tells: ranked(tells),
    slash: ranked(slash, 5),
    shouting: n.shouting,
    startsNo: n.startsNo,
    questions: n.questions,
    hours,
    peakHour: hours.indexOf(Math.max(...hours)),
    nightShare: share(night, n.prompts),
    weekendShare: share(dow[0] + dow[6], n.prompts),
    dow,
    interrupts: n.interrupts,
    compactions: n.compactions,
    dropped: n.dropped,
    refusals: n.refusals,
    apiErrors: n.apiErrors,
    toolErrors: n.toolErrors,
    webSearches: n.web,
    lines: { added: n.added, removed: n.removed },
    prs: n.prs,
    days: { active: dayList.length, streak: longestStreak(Object.keys(days)), biggest: dayList[0] ? { day: dayList[0][0], ...dayList[0][1] } : null, tokens: Object.fromEntries(dayList.map(([day, { tok }]) => [day, tok])) },
    projects: projectList.slice(0, 8).map(({ key, dir, scratch: _, ...project }) => project),
    projectCount: projectList.length,
    oneShot: projectList.filter((project) => project.sessions === 1).length,
    scratchSessions: scratch,
    longest: longest && longest.activeMs > 0 ? longest : null,
    git: git?.available && repos.length
      ? {
          repos: repos.length, commits, ai: aiCommits, aiShare: share(aiCommits, commits), by: ranked(credited, 4),
          late: repos.reduce((sum, repo) => sum + repo.late, 0),
          repeated: repeated && repeated.n >= 3 ? repeated : null,
        }
      : null,
    github,
    local: local ? { count: local.count, bytes: local.bytes, husks: local.husks, runtimes: local.runtimes, top: local.models.slice(0, 5) } : null,
    sources,
  };
}
