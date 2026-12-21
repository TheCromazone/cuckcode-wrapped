#!/usr/bin/env node
// Rebuilds src/prices.json from LiteLLM's public price list (MIT licensed).
//   node scripts/update-prices.mjs             downloads the current list
//   node scripts/update-prices.mjs prices.json reads a copy you already have
// Claude prices are not taken from here; they live in src/pricing.mjs.

import fs from 'node:fs';

const SOURCE = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
// First-party price lists only, in the order they win a name clash.
const PROVIDERS = ['openai', 'gemini', 'xai', 'deepseek', 'mistral', 'dashscope', 'moonshot', 'zai', 'minimax'];
const SKIP = /^ft:|audio|tts|realtime|image|lyria|embed|search-preview|computer-use|robotics|deep-research|transcribe|genie/;

const input = process.argv[2];
const raw = input ? fs.readFileSync(input, 'utf8') : await (await fetch(SOURCE)).text();
const list = JSON.parse(raw);

const perMillion = (value) => (typeof value === 'number' && value >= 0 ? Number((value * 1e6).toPrecision(6)) : null);
const models = {};
for (const provider of PROVIDERS) {
  for (const [key, entry] of Object.entries(list)) {
    if (!entry || entry.litellm_provider !== provider) continue;
    if (entry.mode !== 'chat' && entry.mode !== 'responses') continue;
    const id = key.toLowerCase().slice(key.lastIndexOf('/') + 1);
    if (SKIP.test(id) || models[id]) continue;
    const price = [perMillion(entry.input_cost_per_token), perMillion(entry.output_cost_per_token)];
    if (!price[0] || !price[1]) continue;
    price.push(perMillion(entry.cache_read_input_token_cost) ?? price[0]);
    price.push(perMillion(entry.cache_creation_input_token_cost) ?? price[0]);
    models[id] = price;
  }
}

const out = {
  source: SOURCE,
  license: 'MIT, (c) Berri AI',
  fetched: new Date().toISOString().slice(0, 10),
  unit: 'USD per million tokens: [input, output, cache read, cache write]',
  models: Object.fromEntries(Object.entries(models).sort(([a], [b]) => a.localeCompare(b))),
};
const target = new URL('../src/prices.json', import.meta.url);
fs.writeFileSync(target, JSON.stringify(out, null, 0).replace(/\],/g, '],\n').replace('"models":{', '"models":{\n') + '\n');
console.log(`${Object.keys(models).length} models written to src/prices.json`);
