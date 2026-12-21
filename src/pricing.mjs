// List prices in USD per million tokens, plus the small amount of model
// trivia the story needs (who made it, is it open weights, how grand is it).
//
// Claude: https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-21).
//   Cache writes are 1.25x (5 minute) and 2x (1 hour) of base input on every model.
// Everyone else: src/prices.json, a trimmed copy of LiteLLM's public price list.
// A model that is in neither place is left unpriced rather than guessed.

import fs from 'node:fs';

const row = (input, output, read, write = input * 1.25) => ({ input, output, read, write5m: write, write1h: input * 2 });

// First match wins, so the more specific pattern has to come first.
const CLAUDE = [
  [/(fable|mythos)-5-2/, row(8, 40, 0.2)],
  [/(fable|mythos)-5-1/, row(10, 50, 0.25)],
  [/(fable|mythos)-5(?!-\d(?!\d))/, row(10, 50, 1)],
  [/opus-5-[56](?!\d)/, row(4, 20, 0.2)],
  [/opus-5(?!-\d(?!\d))/, row(5, 25, 0.5)],
  [/opus-4-[5-8](?!\d)/, row(5, 25, 0.5)],
  [/opus-4(-1)?(?!-\d(?!\d))/, row(15, 75, 1.5)],
  [/sonnet-5-[56](?!\d)/, row(2, 10, 0.1)],
  [/sonnet-5(?!-\d(?!\d))/, row(2, 10, 0.2)],
  [/sonnet-4(-[56])?(?!-\d(?!\d))/, row(3, 15, 0.3)],
  [/haiku-5-5/, row(0.1, 0.5, 0.01)],
  [/haiku-4-5/, row(1, 5, 0.1)],
];

// Claude Haiku 5.5 charges more once a single prompt passes 100,000 tokens.
const HAIKU_55_LONG = row(0.5, 2.5, 0.05);
const FAST_MODE = /(fable|mythos)-5-2|opus-5-[56](?!\d)|opus-5(?!-\d(?!\d))/;
const WEB_SEARCH_USD = 0.01;
const FREE = { ...row(0, 0, 0), local: true };

const IS_CLAUDE = /claude|(?:^|[-/.])(?:opus|sonnet|haiku|fable|mythos)(?:[-.\d]|$)/;
const LOCAL_PROVIDER = /ollama|lm-?studio|llama[-_.]?cpp|llama-server|mlx|vllm|koboldcpp|jan\b|local|localhost|127\.0\.0\.1/;
// "qwen2.5-coder:32b", "llama3.2:latest", "something.gguf", "hf.co/org/repo"
const LOCAL_MODEL = /\.gguf$|-gguf(?:[:/]|$)|^hf\.co\/|:(?:\d+(?:\.\d+)?[bm]\b|latest$)|:[\w.]*q\d_/;
const OPEN_WEIGHTS =
  /llama|qwen|qwq|deepseek|mistral|mixtral|codestral|devstral|ministral|gemma|phi-?\d|gpt-oss|glm|kimi|granite|nemotron|starcoder|hermes|dolphin|wizard|gguf/;

const VENDORS = [
  ['Anthropic', IS_CLAUDE],
  ['OpenAI', /^(?:gpt|o[1-9]\b|chatgpt|codex|davinci|daybreak)|openai/],
  ['Google', /gemini|gemma|antigravity|palm-|bison/],
  ['xAI', /grok/],
  ['Meta', /llama|muse-spark/],
  ['Mistral', /mistral|mixtral|codestral|devstral|magistral|ministral|pixtral/],
  ['DeepSeek', /deepseek/],
  ['Alibaba', /qwen|qwq/],
  ['Moonshot', /kimi|moonshot/],
  ['Zhipu', /glm|zhipu/],
  ['Microsoft', /phi-?\d|wizardlm/],
  ['MiniMax', /minimax/],
  ['Cohere', /^command|cohere/],
  ['NVIDIA', /nemotron/],
  ['IBM', /granite/],
];

let snapshot;
function otherPrices() {
  if (!snapshot) {
    try {
      snapshot = JSON.parse(fs.readFileSync(new URL('./prices.json', import.meta.url), 'utf8'));
    } catch {
      snapshot = { models: {} };
    }
  }
  return snapshot;
}

/** Where the non-Claude prices came from and when, for the fine print. */
export function priceSource() {
  const { source = '', fetched = '' } = otherPrices();
  return { claude: 'platform.claude.com/docs/en/about-claude/pricing', others: source, fetched };
}

const lower = (value) => String(value || '').toLowerCase().trim();

/** Progressively looser spellings of a model id, most exact first. */
function spellings(model) {
  const id = lower(model).replace(/^models\//, '');
  const bare = id.slice(id.lastIndexOf('/') + 1).replace(/:(?:free|nitro|thinking|extended|online|floor|exacto)$/, '');
  const undated = bare.replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, '');
  const settled = undated.replace(/-(?:preview|latest|exp|experimental)$/, '');
  const plain = settled.replace(/-(?:minimal|low|medium|high|xhigh|max|thinking|fast)$/, '');
  return [...new Set([id, bare, undated, settled, plain])];
}

/** True when the tokens were produced on the person's own hardware. */
export function isLocal(model, provider) {
  return LOCAL_PROVIDER.test(lower(provider)) || LOCAL_MODEL.test(lower(model));
}

export function isOpenWeights(model, provider) {
  return isLocal(model, provider) || OPEN_WEIGHTS.test(lower(model));
}

export function priceFor(model, provider) {
  const id = lower(model);
  if (!id) return null;
  if (isLocal(id, provider)) return FREE;
  if (IS_CLAUDE.test(id)) {
    const dashed = id.replace(/(\d)\.(\d)/g, '$1-$2');
    for (const [pattern, price] of CLAUDE) if (pattern.test(dashed)) return price;
    return null;
  }
  const { models } = otherPrices();
  for (const name of spellings(id)) {
    const hit = models[name];
    if (hit) return row(hit[0], hit[1], hit[2], hit[3]);
  }
  return null;
}

/**
 * Cost of one API response at list price.
 * `u` is { in, out, cw5, cw1, cr, web, fast } in tokens (web = search requests);
 * `in` excludes cached tokens. When the model has no known price, the amount
 * the harness itself recorded (`reported`) is used, or 0. Pass `long: false`
 * when the usage is a sum of many calls and its size says nothing about any one.
 */
export function costOf(model, usage, { provider, reported = 0, long = true } = {}) {
  const id = lower(model);
  let price = priceFor(id, provider);
  if (!price) return reported > 0 ? reported : 0;
  const u = { in: 0, out: 0, cr: 0, cw5: 0, cw1: 0, web: 0, ...usage };
  if (long && /haiku-5-5/.test(id) && u.in + u.cr + u.cw5 + u.cw1 > 100_000) price = HAIKU_55_LONG;
  const tokens =
    u.in * price.input + u.out * price.output + u.cw5 * price.write5m + u.cw1 * price.write1h + u.cr * price.read;
  const speed = u.fast && FAST_MODE.test(id) ? 2 : 1;
  return (tokens * speed) / 1e6 + u.web * WEB_SEARCH_USD;
}

export function vendorOf(model, provider) {
  const id = lower(model);
  if (isLocal(id, provider) && !VENDORS.some(([, pattern]) => pattern.test(id))) return 'Your own machine';
  for (const [name, pattern] of VENDORS) if (pattern.test(id)) return name;
  const from = lower(provider).replace(/[^a-z0-9]+/g, ' ').trim();
  return from ? from[0].toUpperCase() + from.slice(1) : 'Unknown lab';
}

function claudeName(id) {
  const rest = id
    .replace(/^.*claude-/, '')
    .replace(/\[.*?\]/g, '')
    .replace(/-(\d{8}|latest)$/, '')
    .replace(/-v\d+(:\d+)?$/, '');
  const family = rest.match(/[a-z]{4,}/);
  if (!family) return null;
  const version = rest
    .replace(family[0], '')
    .split('-')
    .filter((part) => /^\d{1,2}(\.\d)?$/.test(part))
    .join('.');
  const name = family[0][0].toUpperCase() + family[0].slice(1);
  return version ? `${name} ${version}` : name;
}

/** "claude-opus-4-5-20251101" -> "Opus 4.5", "gpt-5.1-codex" -> "GPT-5.1 Codex", "qwen2.5-coder:32b" -> "Qwen2.5 Coder 32b". */
export function modelName(model) {
  const id = lower(model);
  if (!id) return 'Unknown model';
  if (IS_CLAUDE.test(id)) {
    const name = claudeName(id);
    if (name) return name;
  }
  const bare = id
    .replace(/^models\//, '')
    .replace(/^.*\//, '')
    .replace(/\.gguf$/, '')
    .replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, '');
  const words = bare
    .split(/[-_:\s]+/)
    .filter(Boolean)
    .map((word) => {
      if (/^(?:gpt|glm|oss|qwq|ai|it)$/.test(word)) return word.toUpperCase();
      if (/^\d/.test(word) || /^[a-z]\d/.test(word)) return word;
      return word[0].toUpperCase() + word.slice(1);
    });
  return words.join(' ').replace(/^GPT (?=\d)/, 'GPT-') || 'Unknown model';
}

/** Coarse tier for the persona and the copy: 'flagship' | 'mid' | 'small' | 'local' | 'other'. */
export function modelTier(model, provider) {
  const id = lower(model);
  if (isLocal(id, provider)) return 'local';
  if (IS_CLAUDE.test(id)) {
    if (/opus|fable|mythos/.test(id)) return 'flagship';
    return /haiku/.test(id) ? 'small' : 'mid';
  }
  const price = priceFor(id, provider);
  if (!price) return 'other';
  if (price.output >= 15) return 'flagship';
  return price.output >= 2 ? 'mid' : 'small';
}
