// The one shape every harness is reduced to. A source reads its own log
// format and calls these helpers; nothing downstream knows where a session
// came from beyond `session.harness`.

import { costOf } from './pricing.mjs';

export const IDLE_GAP_MS = 5 * 60 * 1000;
const TYPED_WORD_CAP = 300; // longer "prompts" are pastes, not typing
const XML_BLOCK = /<([a-z][\w-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g;
const HARNESS_TEXT = /^(?:\[(?:SYSTEM NOTIFICATION|handback|Cross|Your previous response)|Caveat:)/;

/** Phrases worth counting in what the person typed. Keys are stable ids. */
export const TELLS = {
  fix: /\bfix(?:es|ed|ing)?\b/g,
  just: /\bjust\b/g,
  still: /\bstill\b/g,
  again: /\bagain\b/g,
  why: /\bwhy\b/g,
  actually: /\bactually\b/g,
  quick: /\b(?:quick|quickly)\b/g,
  simple: /\b(?:simple|simply|easy|trivial)\b/g,
  broken: /\b(?:broken|broke|not working|doesn'?t work|isn'?t working)\b/g,
  please: /\b(?:please|pls|plz)\b/g,
  thanks: /\b(?:thanks|thank you|thx)\b/g,
  sorry: /\b(?:sorry|my bad|apologi[sz]e)\b/g,
  perfect: /\b(?:perfect|awesome|amazing|love it)\b/g,
  revert: /\b(?:revert|undo|roll ?back|go back to)\b/g,
  swears: /\b(?:fuck\w*|shit\w*|damn\w*|wtf|ffs|bullshit|goddamn\w*)\b/g,
  ultrathink: /\b(?:ultrathink|think (?:hard|harder|deeply))\b/g,
  slop: /\b(?:slop|hallucinat\w+)\b/g,
};

const SHELL_HABITS = {
  rmrf: /\brm\s+(?:-[a-zA-Z]*\s+)*-[a-zA-Z]*(?:rf|fr)[a-zA-Z]*\b/,
  force: /\bgit\s+push\b[^|;&]*(?:--force\b|--force-with-lease\b|\s-f\b)/,
  sudo: /(?:^|[;&|]\s*)sudo\s/,
  reset: /\bgit\s+reset\s+--hard\b/,
  noverify: /--no-verify\b/,
};

// Every harness names its tools differently. These are the names the story uses.
const TOOL_KINDS = [
  ['Planning', /(?:^|_)(?:todowrite|todoread|update_plan|todo_write|write_todos|update_todo_list|update_focus|task_boundary|exitplanmode|enterplanmode|taskcreate|taskupdate)$/],
  ['MCP tools', /^mcp__|^mcp\./],
  ['Shell', /^(?:bash|shell|shell_command|local_shell|exec_command|unified_exec|container\.exec|run_shell_command|run_terminal_cmd|run_in_terminal|run_command|execute_command|terminal|bashoutput|killshell|killbash)$/],
  ['Scripts', /^(?:exec|js|python|code_execution|repl|run_code)$/],
  ['Read', /^(?:read|read_file|read_many_files|read_text_file|view|view_file|view_image|cat|notebookread|list_dir|list_directory|ls)$/],
  ['Edit', /^(?:edit|multiedit|apply_patch|replace|str_replace|str_replace_editor|str_replace_based_edit_tool|edit_file|replace_in_file|patch|notebookedit|search_replace|apply_diff)$/],
  ['Write', /^(?:write|write_file|create_file|write_to_file|create)$/],
  ['Search', /^(?:grep|glob|search|search_file_content|find|rg|codebase_search|search_files|list_files|file_search|grep_search|toolsearch)$/],
  ['Web', /^(?:webfetch|websearch|web_fetch|web_search|google_web_search|search_web|fetch|browser|webview_browser|browser_subagent|read_url_content|web\.run|read_web_page)$/],
  ['Subagents', /^(?:agent|task|spawn_agent|invoke_subagent|subagent|subagenthandback|new_task|delegate|send_input|sendmessage)$/],
];

export function toolKind(name) {
  const id = String(name || '').toLowerCase();
  for (const [kind, pattern] of TOOL_KINDS) if (pattern.test(id)) return kind;
  return String(name || 'unknown').slice(0, 40);
}

export function newSession(harness, rawId) {
  return {
    id: `${harness}:${rawId}`,
    harness,
    cwd: '',
    project: '', // display name for harnesses that do not record a folder
    title: '',
    branch: '',
    first: 0,
    last: 0,
    activeMs: 0,
    turns: 0,
    sideTurns: 0,
    cost: 0,
    models: {},
    tools: {},
    effort: {},
    entry: {},
    days: {},
    hours: new Array(24).fill(0),
    dow: new Array(7).fill(0),
    prompts: 0,
    typed: 0, // prompts whose text we could read
    words: 0,
    lens: {},
    longest: 0,
    firstPrompt: '',
    tells: {},
    slash: {},
    shouting: 0,
    startsNo: 0,
    questions: 0,
    interrupts: 0,
    compactions: 0,
    dropped: 0,
    apiErrors: 0,
    toolErrors: 0,
    refusals: 0,
    thinkMs: 0,
    perm: { user: 0, classifier: 0, rule: 0, denied: 0 },
    shell: { n: 0, rmrf: 0, force: 0, sudo: 0, reset: 0, noverify: 0 },
    added: 0,
    removed: 0,
    prs: [],
  };
}

const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const lineCount = (s) => (typeof s === 'string' && s.length ? s.split('\n').length : 0);
export const bump = (obj, key, by = 1) => {
  obj[key] = (obj[key] || 0) + by;
};
export const dayBucket = (session, ts) => (session.days[dayKey(ts)] ||= { tok: 0, cost: 0, prompts: 0 });
export const inRange = (ts, from, to) => Number.isFinite(ts) && ts >= from && ts < to;

/** Any of: epoch seconds, epoch ms, ISO string, "YYYY-MM-DD HH:MM:SS" (UTC). NaN when unreadable. */
export function toMs(value) {
  if (typeof value === 'number') return value > 0 ? (value < 1e11 ? value * 1000 : value) : NaN;
  if (typeof value !== 'string' || !value) return NaN;
  if (/^\d+(\.\d+)?$/.test(value)) return toMs(Number(value));
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(value)) return Date.parse(value.replace(' ', 'T') + 'Z');
  return Date.parse(value);
}

/** Note that something happened at `ts`. Main-thread events also build up active time. */
export function touch(session, ts, main = true) {
  if (!session.first || ts < session.first) session.first = ts;
  if (ts > session.last) session.last = ts;
  if (!main) return;
  if (session._prev && ts > session._prev && ts - session._prev < IDLE_GAP_MS) session.activeMs += ts - session._prev;
  if (!session._prev || ts > session._prev) session._prev = ts;
}

export function modelTotals(session, model, provider) {
  const totals = (session.models[model] ||= { in: 0, out: 0, cr: 0, cw5: 0, cw1: 0, think: 0, web: 0, turns: 0, cost: 0 });
  if (provider && !totals.p) totals.p = String(provider);
  return totals;
}

/**
 * One model response.
 * `usage` is { in, out, cr, cw, think }: `in` without cached tokens, `out`
 * including reasoning, `think` the reasoning share of `out`.
 * `reported` is the cost the harness wrote down, used only for unpriced models.
 */
export function addTurn(session, { ts, model, provider = '', usage = {}, side = false, reported = 0 }) {
  if (!model) return 0;
  const u = {
    in: Math.max(0, usage.in || 0),
    out: Math.max(0, usage.out || 0),
    cr: Math.max(0, usage.cr || 0),
    cw5: Math.max(0, usage.cw || 0),
    cw1: 0,
    think: Math.max(0, usage.think || 0),
    web: 0,
    fast: false,
  };
  const totals = modelTotals(session, model, provider);
  totals.turns++;
  if (side) session.sideTurns++;
  else session.turns++;
  totals.in += u.in;
  totals.out += u.out;
  totals.cr += u.cr;
  totals.cw5 += u.cw5;
  totals.think += u.think;
  const cost = costOf(model, u, { provider, reported });
  totals.cost += cost;
  session.cost += cost;
  const day = dayBucket(session, ts);
  day.tok += u.in + u.out + u.cr + u.cw5;
  day.cost += cost;
  touch(session, ts, !side);
  return cost;
}

/** What the person actually typed, with harness-injected blocks removed. */
export function humanText(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(XML_BLOCK, ' ').trim();
  text = text.replace(/^(?:\[Image[^\]]*\]\s*)+/, '').trim();
  if (!text || HARNESS_TEXT.test(text)) return '';
  return text;
}

/** One thing the person sent. Pass `text` when it is readable; null still counts the prompt. */
export function recordPrompt(session, ts, text) {
  const when = new Date(ts);
  session.prompts++;
  session.hours[when.getHours()]++;
  session.dow[when.getDay()]++;
  dayBucket(session, ts).prompts++;
  touch(session, ts);
  if (typeof text !== 'string' || !text.trim()) return;

  const words = text.trim().split(/\s+/).length;
  session.typed++;
  session.words += Math.min(words, TYPED_WORD_CAP);
  bump(session.lens, Math.min(words, TYPED_WORD_CAP));
  if (words > session.longest) session.longest = words;
  if (!session.firstPrompt) session.firstPrompt = text.replace(/\s+/g, ' ').trim().slice(0, 140);

  if (words > TYPED_WORD_CAP) return; // a paste: its vocabulary is not the person's
  const lower = text.toLowerCase();
  for (const [tell, pattern] of Object.entries(TELLS)) {
    const hits = lower.match(pattern);
    if (hits) bump(session.tells, tell, hits.length);
  }
  const letters = text.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 12 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.8) session.shouting++;
  if (/^(?:no|nope|wrong|not what)\b/i.test(text.trim())) session.startsNo++;
  if (text.includes('?')) session.questions++;
}

function commandText(input) {
  if (typeof input === 'string') return input;
  if (!input || typeof input !== 'object') return '';
  const value = input.command ?? input.cmd ?? input.CommandLine ?? input.script ?? input.code ?? '';
  return Array.isArray(value) ? value.join(' ') : typeof value === 'string' ? value : '';
}

function patchLines(session, patch) {
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) session.added++;
    else if (line.startsWith('-') && !line.startsWith('---')) session.removed++;
  }
}

/** One tool call. `input` is whatever the harness logged: an object, or raw text. */
export function recordTool(session, name, input) {
  const kind = toolKind(name);
  bump(session.tools, kind);
  const fields = input && typeof input === 'object' ? input : {};

  if (kind === 'Shell' || kind === 'Scripts') {
    session.shell.n++;
    const command = commandText(input);
    for (const [habit, pattern] of Object.entries(SHELL_HABITS)) if (pattern.test(command)) session.shell[habit]++;
    if (command.includes('*** Begin Patch')) patchLines(session, command);
  } else if (kind === 'Write') {
    session.added += lineCount(fields.content ?? fields.contents ?? fields.file_text ?? fields.text);
  } else if (kind === 'Edit') {
    const patch = typeof input === 'string' ? input : (fields.patch ?? fields.input ?? fields.diff);
    if (typeof patch === 'string') patchLines(session, patch);
    session.added += lineCount(fields.new_string ?? fields.new_str ?? fields.new_source);
    session.removed += lineCount(fields.old_string ?? fields.old_str);
    for (const edit of Array.isArray(fields.edits) ? fields.edits : []) {
      session.added += lineCount(edit?.new_string ?? edit?.new_str);
      session.removed += lineCount(edit?.old_string ?? edit?.old_str);
    }
  }
}

/** Strip scratch fields. Returns false for a session with nothing in it. */
export function finish(session) {
  delete session._prev;
  return session.turns + session.sideTurns + session.prompts > 0;
}
