// Numbers in, pages out: the statistics, the script, and the whole pipeline on sample data.

import assert from 'node:assert/strict';
import test from 'node:test';

import { demoContext, demoSessions } from '../src/demo.mjs';
import { addTurn, finish, newSession, recordPrompt, recordTool } from '../src/session.mjs';
import { aggregate } from '../src/stats.mjs';
import { buildStory, bytes, duration, money, persona, short, words } from '../src/story.mjs';
import { buildWrapped, rangeOf } from '../src/wrapped.mjs';

const TEMPLATES = ['teaser', 'count', 'stat', 'list', 'card', 'recap'];
const THEMES = ['ember', 'acid', 'violet'];
const ARTS = ['arcs', 'rings', 'blobs', 'fan'];

/** Every string anywhere inside a value. */
function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object') for (const inner of Object.values(value)) strings(inner, out);
  return out;
}

function assertReadable(pages) {
  for (const page of pages) {
    assert.ok(TEMPLATES.includes(page.template), `${page.id}: template ${page.template}`);
    assert.ok(THEMES.includes(page.theme), `${page.id}: theme ${page.theme}`);
    assert.ok(ARTS.includes(page.art), `${page.id}: art ${page.art}`);
    for (const text of strings(page)) {
      assert.doesNotMatch(text, /undefined|NaN|Infinity|\bnull\b|\[object/, `${page.id}: "${text}"`);
      assert.doesNotMatch(text, /!/, `${page.id} shouts: "${text}"`);
    }
  }
}

function tiny() {
  const session = newSession('codex', 'only');
  const ts = new Date(2026, 2, 3, 14, 0).getTime();
  session.cwd = '/work/thing';
  recordPrompt(session, ts, 'add a readme');
  addTurn(session, { ts: ts + 1000, model: 'gpt-6.3-astra', provider: 'openai', usage: { in: 1200, out: 300, cr: 9000 } });
  finish(session);
  return session;
}

test('figures are written the way a person would say them', () => {
  assert.equal(words(1_234_567), '1.23 million');
  assert.equal(short(1_234_567), '1.23M');
  assert.equal(money(1234.5), '$1,235');
  assert.equal(bytes(187.4e9), '187 GB');
  assert.equal(duration(5.1 * 3.6e6), '5h 06m');
});

test('statistics add up across harnesses and group sessions by repository', () => {
  const noon = new Date(2026, 5, 1, 12, 0).getTime();
  const a = newSession('claude-code', 'a');
  a.cwd = '/work/app';
  recordPrompt(a, noon, 'please fix it');
  addTurn(a, { ts: noon + 1000, model: 'claude-opus-5-5', provider: 'anthropic', usage: { in: 100, out: 50, cr: 850 } });
  recordTool(a, 'Bash', { command: 'npm test' });
  const b = newSession('codex', 'b');
  b.cwd = '/work/app/packages/web';
  recordPrompt(b, noon + 2 * 3.6e6, 'now the other one');
  addTurn(b, { ts: noon + 2 * 3.6e6 + 1000, model: 'gpt-6.3-astra', provider: 'openai', usage: { in: 300, out: 200 } });
  const c = newSession('opencode', 'c');
  c.cwd = '/work/notes';
  addTurn(c, { ts: noon + 26 * 3.6e6, model: 'qwen2.5-coder:32b', provider: 'ollama', usage: { in: 400, out: 100 } });
  [a, b, c].forEach(finish);

  const git = {
    available: true,
    repos: [{ root: '/work/app', commits: 10, ai: 9, by: { Claude: 9 }, subjects: { fix: 4 }, late: 2 }],
    byDir: { '/work/app': '/work/app', '/work/app/packages/web': '/work/app' },
  };
  const stats = aggregate([a, b, c], { git, github: null, local: null, sources: [], label: '2026', homeDir: '/home/someone' });

  assert.equal(stats.sessions, 3);
  assert.deepEqual([stats.tokens.in, stats.tokens.out, stats.tokens.cr, stats.tokens.total], [800, 350, 850, 2000]);
  assert.equal(stats.prompts, 2);
  assert.deepEqual(stats.vendors.map((vendor) => vendor.name), ['Anthropic', 'OpenAI', 'Alibaba']);
  assert.ok(Math.abs(stats.vendors.reduce((sum, vendor) => sum + vendor.share, 0) - 1) < 1e-9);
  assert.deepEqual(stats.harnesses.map((harness) => harness.name), ['Claude Code', 'Codex', 'OpenCode']);
  assert.equal(stats.localTokens, 500);
  assert.equal(stats.days.active, 2);
  const app = stats.projects.find((project) => project.name === 'app');
  assert.deepEqual([app.sessions, app.harnesses, app.commits, app.aiCommits], [2, ['Claude Code', 'Codex'], 10, 9]);
  assert.equal(stats.git.aiShare, 0.9);
  assert.equal(stats.shell.n, 1);
});

test('the sample story is complete, clean and the same every time', () => {
  const build = () => {
    const sessions = demoSessions('2026');
    return buildStory(aggregate(sessions, { ...demoContext(sessions), label: '2026' }), { label: '2026', demo: true });
  };
  const story = build();
  assert.deepEqual(story, build());
  assert.equal(story.edition, '2026');
  assert.ok(story.pages.length >= 25);
  assert.equal(story.pages[0].id, 'hello');
  assert.deepEqual(story.pages.slice(-2).map((page) => page.id), ['card', 'recap']);
  assert.equal(new Set(story.pages.map((page) => page.id)).size, story.pages.length);
  assertReadable(story.pages);

  const chapters = story.pages.map((page) => page.chapter);
  assert.deepEqual(chapters, [...chapters].sort((x, y) => x - y));
  assert.deepEqual([...new Set(chapters)], [0, 1, 2, 3, 4]);
  for (const page of story.pages.filter((page) => page.template === 'list')) assert.ok(page.rows.length >= 2 && page.rows.length <= 5);

  const card = story.pages.at(-2);
  assert.match(card.code, /^[ND][AM][FS][XE]$/);
  assert.deepEqual(card.traits.map((trait) => trait.letter).join(''), card.code);
});

test('nothing a person typed can reach the poster', () => {
  const sessions = demoSessions('2026');
  const stats = aggregate(sessions, { ...demoContext(sessions), label: '2026' });
  const story = buildStory(stats, { label: '2026', demo: true });
  const quoting = story.pages.filter((page) => page.private);
  assert.deepEqual(quoting.map((page) => page.id), ['sitting']);
  assert.ok(quoting[0].body.includes(stats.longest.firstPrompt));
  const recap = JSON.stringify(story.pages.at(-1));
  assert.ok(!recap.includes(stats.longest.firstPrompt));
  for (const session of sessions) if (session.firstPrompt) assert.ok(!recap.includes(session.firstPrompt));
});

test('the calendar has every day of the year and one peak', () => {
  const stats = aggregate([tiny()], { label: '2026' });
  const viz = (label) => buildStory(stats, { label }).pages.find((page) => page.id === 'bigday').viz;
  assert.deepEqual(viz('2026').months.map((days) => days.length), [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);
  assert.equal(viz('2026').months[2][2], 5); // 3 March
  assert.equal(viz('2026').months.flat().filter(Boolean).length, 1);
  assert.equal(viz('all'), undefined); // more than one year does not fit in one
});

test('a single small session still makes a story', () => {
  const stats = aggregate([tiny()], { git: null, github: null, local: null, sources: [], label: '2026' });
  const story = buildStory(stats, { label: '2026' });
  assertReadable(story.pages);
  assert.ok(story.pages.length >= 8);
  assert.match(persona(stats).code, /^[ND][AM][FS][XE]$/);
});

test('no sessions at all is survivable', () => {
  const stats = aggregate([], { label: '2026' });
  assert.equal(stats.sessions, 0);
  assert.doesNotThrow(() => buildStory(stats, { label: '2026' }));
});

test('a year means that calendar year, in local time', () => {
  const range = rangeOf({ year: 2025 });
  assert.equal(range.label, '2025');
  assert.equal(range.from, new Date(2025, 0, 1).getTime());
  assert.equal(range.to, new Date(2026, 0, 1).getTime());
  assert.deepEqual(rangeOf({ all: true }), { from: -Infinity, to: Infinity, label: 'all' });
  assert.equal(rangeOf().label, String(new Date().getFullYear()));
});

test('the whole pipeline runs on sample data and reports progress', async () => {
  const steps = [];
  const wrapped = await buildWrapped({ demo: true, year: 2026, onProgress: (progress) => steps.push(progress.step) });
  assert.equal(wrapped.meta.demo, true);
  assert.equal(wrapped.meta.label, '2026');
  assert.equal(wrapped.meta.sessions, wrapped.stats.sessions);
  assert.ok(wrapped.meta.sources.every((source) => source.found && source.sessions > 0));
  assert.ok(wrapped.pages.length >= 25);
  assert.deepEqual(steps, ['Writing it up']);
});
