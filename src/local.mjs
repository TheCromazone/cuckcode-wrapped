// Open-weights models sitting on this machine: Ollama, LM Studio, the
// Hugging Face cache, llama.cpp's cache, and loose .gguf files in project
// folders. Only names and sizes are read, never the weights.

import fs from 'node:fs';
import path from 'node:path';
import { existing, home, readJson, walk } from './fsutil.mjs';

const RUNTIMES = { ollama: 'Ollama', 'llama-server': 'llama.cpp', 'llama-cli': 'llama.cpp', lms: 'LM Studio', 'mlx_lm.server': 'MLX', vllm: 'vLLM' };
const HUSK_BYTES = 1024 * 1024; // under 1 MB there are no weights in there, just the intention

const env = (name) => (process.env[name] ? [process.env[name]] : []);
const sizeOf = (file) => {
  try {
    return fs.lstatSync(file).size;
  } catch {
    return 0;
  }
};

function ollama() {
  const dirs = existing([...env('OLLAMA_MODELS'), path.join(home(), '.ollama', 'models')].map((dir) => path.join(dir, 'manifests')));
  const out = [];
  for (const dir of dirs) {
    for (const { file } of walk(dir, () => true, { depth: 5 })) {
      const manifest = readJson(file, 1024 * 1024);
      if (!Array.isArray(manifest?.layers)) continue;
      const [tag, model, namespace] = file.split(path.sep).reverse();
      const name = `${namespace && namespace !== 'library' ? `${namespace}/` : ''}${model}:${tag}`;
      out.push({ name, bytes: manifest.layers.reduce((sum, layer) => sum + (layer?.size || 0), 0), where: 'Ollama' });
    }
  }
  return out;
}

function ggufFolders(dirs, where, depth) {
  const byFolder = new Map();
  for (const dir of existing(dirs)) {
    for (const { file, size } of walk(dir, (name) => name.endsWith('.gguf'), { depth, skip: /^(?:node_modules|\.git|\.venv|venv|dist|build)$/ })) {
      const folder = path.dirname(file);
      const name = where === 'A project folder' ? path.basename(file, '.gguf') : path.relative(dir, folder) || path.basename(file, '.gguf');
      const entry = byFolder.get(name) || { name, bytes: 0, where };
      entry.bytes += size;
      byFolder.set(name, entry);
    }
  }
  return [...byFolder.values()];
}

function huggingFace() {
  const hubs = existing([
    ...env('HF_HUB_CACHE'),
    ...env('HF_HOME').map((dir) => path.join(dir, 'hub')),
    path.join(process.env.XDG_CACHE_HOME || path.join(home(), '.cache'), 'huggingface', 'hub'),
  ]);
  const out = [];
  for (const hub of hubs) {
    let entries = [];
    try {
      entries = fs.readdirSync(hub);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.startsWith('models--')) continue;
      const blobs = walk(path.join(hub, entry, 'blobs'), () => true, { depth: 0 });
      out.push({ name: entry.slice('models--'.length).replace(/--/g, '/'), bytes: blobs.reduce((sum, blob) => sum + sizeOf(blob.file), 0), where: 'Hugging Face cache' });
    }
  }
  return out;
}

function runtimes() {
  const found = new Set();
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const [binary, name] of Object.entries(RUNTIMES)) {
      if (!found.has(name) && (fs.existsSync(path.join(dir, binary)) || fs.existsSync(path.join(dir, `${binary}.exe`)))) found.add(name);
    }
  }
  return [...found];
}

/** `projectDirs` are folders seen in sessions; they are searched two levels deep for .gguf files. */
export function scanLocal(projectDirs = []) {
  const cache = process.env.XDG_CACHE_HOME || path.join(home(), '.cache');
  let models = [];
  try {
    models = [
      ...ollama(),
      ...ggufFolders([path.join(home(), '.lmstudio', 'models'), path.join(cache, 'lm-studio', 'models')], 'LM Studio', 4),
      ...huggingFace(),
      ...ggufFolders([...env('LLAMA_CACHE'), path.join(home(), 'Library', 'Caches', 'llama.cpp'), path.join(cache, 'llama.cpp')], 'llama.cpp cache', 1),
      ...ggufFolders(projectDirs.filter((dir) => dir && dir !== home()), 'A project folder', 2),
    ];
  } catch {
    /* an unreadable cache is not worth failing the scan for */
  }
  models.sort((a, b) => b.bytes - a.bytes);
  return {
    models: models.slice(0, 200),
    count: models.length,
    bytes: models.reduce((sum, model) => sum + model.bytes, 0),
    husks: models.filter((model) => model.bytes < HUSK_BYTES).length,
    runtimes: runtimes(),
  };
}
