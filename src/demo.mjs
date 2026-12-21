// Invented sessions for --demo and for the screenshots. They go through the
// same helpers as real logs, so the demo exercises the real pipeline.
// Nothing here describes a real person or project.

import { addTurn, bump, finish, newSession, recordPrompt, recordTool } from './session.mjs';
import { harnessName } from './sources/index.mjs';

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HARNESSES = [
  { id: 'claude-code', weight: 46, effort: 'xhigh', models: [['claude-opus-5-6', 60], ['claude-fable-5-2', 34], ['claude-haiku-5-5', 6]] },
  { id: 'codex', weight: 26, effort: 'xhigh', models: [['gpt-6.3-astra', 82], ['gpt-5.4-mini', 18]] },
  { id: 'gemini-cli', weight: 12, effort: 'high', models: [['gemini-4-neon', 70], ['gemini-3.8-flash', 30]] },
  { id: 'opencode', weight: 11, effort: 'medium', models: [['qwen2.5-coder:32b', 55, 'ollama'], ['deepseek-v4-pro', 30], ['grok-4.5', 15]] },
  { id: 'copilot-cli', weight: 5, effort: 'medium', models: [['gpt-5.4-mini', 100]] },
];
const PROJECTS = [
  ['todo-app-final-v3', 30], ['startup-idea-7', 22], ['dotfiles', 14], ['saas-boilerplate', 12], ['blog-rewrite', 9], ['llm-wrapper-wrapper', 8],
  ['habit-tracker', 3], ['crypto-dashboard', 1], ['recipe-scraper', 1], ['my-own-framework', 1], ['discord-bot', 1], ['portfolio-v9', 1], ['notes-app-but-ai', 1],
];
const PROMPTS = [
  ['just fix it', 14], ['why is it still broken', 9], ['no, the other file', 4], ['can you make it look more modern', 8], ['please run the tests again', 5],
  ['it worked before, undo that', 3], ['actually use tailwind', 5], ['perfect, now do the same for mobile', 4], ['quick question, why is the build failing', 5],
  ['this should be simple', 5], ['make no mistakes this time', 4], ['thanks, ship it', 3], ['sorry, I meant the staging branch', 1], ['WHY DID YOU DELETE THE ENV FILE', 0.4],
  ['again but without the slop', 3], ['fix the fix', 6], ['think harder about the login bug', 2], ['wtf is this error', 1], ['make the button bigger', 7],
  ['add dark mode, should be quick', 4], ['it is still not working', 7], ['no', 2], ['write the readme and make it sound like I wrote it', 3], ['revert everything', 1.5],
  ['can you just make the whole app', 5], ['add a settings page with the usual stuff', 9], ['the tests pass locally, make them pass in CI', 6],
];
const COMMANDS = [
  ['npm test', 30], ['npm run build', 18], ['git status', 22], ['ls -la', 14], ['npm install', 9], ['git diff', 16], ['cat package.json', 10], ['node index.js', 12],
  ['rm -rf node_modules && npm install', 3], ['rm -rf dist', 2], ['git push --force origin main', 0.6], ['git commit -m "fix" --no-verify', 0.5],
  ['git reset --hard HEAD~1', 0.4], ['sudo npm install -g pnpm', 0.2],
];
const HOURS = [9, 6, 4, 2, 1, 0, 0, 1, 2, 4, 5, 6, 6, 5, 6, 7, 6, 5, 6, 8, 10, 13, 15, 12];

const pick = (random, table) => {
  const total = table.reduce((sum, row) => sum + row[1], 0);
  let at = random() * total;
  for (const row of table) if ((at -= row[1]) < 0) return row;
  return table.at(-1);
};

export function demoSessions(label) {
  const random = seeded(20261220);
  const between = (low, high) => Math.floor(low + random() * (high - low));
  const year = /^\d{4}$/.test(label) ? Number(label) : new Date().getFullYear();
  const sessions = [];

  for (let index = 0; index < 214; index++) {
    const harness = pick(random, HARNESSES.map((entry) => [entry, entry.weight]))[0];
    const project = pick(random, PROJECTS)[0];
    const session = newSession(harness.id, `demo-${index}`);
    session.cwd = `/Users/you/code/${project}`;
    session.title = pick(random, PROMPTS)[0];
    const hour = pick(random, HOURS.map((weight, at) => [at, weight]))[0];
    let ts = new Date(year, between(0, 12), between(1, 28), hour, between(0, 60)).getTime();
    bump(session.entry, 'cli');

    const prompts = between(2, harness.id === 'claude-code' ? 34 : 18);
    for (let p = 0; p < prompts; p++) {
      ts += between(20_000, 240_000);
      recordPrompt(session, ts, pick(random, PROMPTS)[0]);
      const turns = between(3, 26);
      for (let turn = 0; turn < turns; turn++) {
        ts += between(4_000, 45_000);
        const [model, , provider] = pick(random, harness.models);
        const local = provider === 'ollama';
        addTurn(session, {
          ts,
          model,
          provider: provider || '',
          usage: { in: between(200, 3000), out: between(150, 2600), cr: local ? 0 : between(20_000, 190_000), cw: local ? 0 : between(0, 9000), think: between(0, 900) },
        });
        bump(session.effort, harness.effort);
        const roll = random();
        if (roll < 0.5) recordTool(session, 'Bash', { command: pick(random, COMMANDS)[0] });
        else if (roll < 0.68) recordTool(session, 'Read', { file_path: 'src/app.js' });
        else if (roll < 0.8) recordTool(session, 'Edit', { old_string: 'a\n'.repeat(between(1, 6)), new_string: 'b\n'.repeat(between(2, 30)) });
        else if (roll < 0.87) recordTool(session, 'Write', { content: 'line\n'.repeat(between(20, 240)) });
        else if (roll < 0.94) recordTool(session, 'Grep', { pattern: 'TODO' });
        else recordTool(session, 'WebSearch', { query: 'how to center a div' });
        if (random() < 0.3) session.perm[random() < 0.04 ? 'user' : random() < 0.6 ? 'classifier' : 'rule']++;
        if (random() < 0.004) session.perm.denied++;
      }
      if (random() < 0.02) session.interrupts++;
      if (random() < 0.035) {
        session.compactions++;
        session.dropped += between(120_000, 600_000);
      }
    }
    session.thinkMs = between(60_000, 1_500_000);
    if (finish(session)) sessions.push(session);
  }
  return sessions;
}

/** Git, GitHub and local-model findings to go with the invented sessions. */
export function demoContext(sessions) {
  const dirs = [...new Set(sessions.map((session) => session.cwd))];
  const repos = dirs.slice(0, 7).map((root, index) => ({
    root,
    commits: 240 - index * 31,
    ai: Math.round((240 - index * 31) * 0.83),
    by: { Claude: 120 - index * 15, Codex: 60 - index * 8 },
    subjects: { fix: 38 - index * 4, wip: 21 - index * 2, 'fix again': 9 },
    late: 22 - index * 3,
  }));
  return {
    git: { available: true, repos, byDir: Object.fromEntries(dirs.map((dir) => [dir, dir])) },
    github: { login: 'you', contributions: 2847, commits: 2210, pullRequests: 96, repos: 61, created: 19, createdUnstarred: 18, stars: 4 },
    local: {
      count: 9,
      bytes: 187.4e9,
      husks: 1,
      runtimes: ['Ollama', 'llama.cpp'],
      models: [
        { name: 'qwen2.5-coder:32b', bytes: 19.8e9, where: 'Ollama' },
        { name: 'llama3.3:70b', bytes: 42.5e9, where: 'Ollama' },
        { name: 'deepseek-r1:32b', bytes: 19.9e9, where: 'Ollama' },
      ],
    },
    sources: [...new Set(sessions.map((session) => session.harness))].map((id) => {
      const count = sessions.filter((session) => session.harness === id).length;
      return { id, name: harnessName(id), verified: true, dirs: ['sample'], files: count, bytes: 0, sessions: count };
    }),
  };
}
