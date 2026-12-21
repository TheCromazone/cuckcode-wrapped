#!/usr/bin/env node
import { spawn } from 'node:child_process';

// node:sqlite still prints an "experimental" notice on some Node versions.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => (String(warning).includes('SQLite') ? undefined : emitWarning.call(process, warning, ...rest));

const HELP = `cuckcode-wrapped: your year of watching models write your code

Usage
  npx github:TheCromazone/cuckcode-wrapped [options]

Options
  --year <yyyy>   wrap a specific year (default: this year)
  --all           wrap everything on disk, whatever the year
  --demo          use invented sample data instead of yours
  --json          print the numbers as JSON and exit
  --port <n>      port for the local page (default: 4747)
  --no-open       do not open the browser
  --no-git        skip local git history
  --no-github     skip the GitHub CLI lookup
  --no-archive    do not keep or read session summaries in ~/.cuckcode-wrapped
  -h, --help      show this
  -v, --version   print the version

Everything is read on this machine and stays on it.`;

function parseArgs(argv) {
  const options = { port: 4747, open: true, git: true, github: true, archive: true };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    const value = () => {
      const next = argv[++index];
      if (next === undefined) throw new Error(`${arg} needs a value`);
      return next;
    };
    if (arg === '--year') options.year = Number(value());
    else if (arg === '--port') options.port = Number(value());
    else if (arg === '--all') options.all = true;
    else if (arg === '--demo') options.demo = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--no-open') options.open = false;
    else if (arg === '--no-git') options.git = false;
    else if (arg === '--no-github') options.github = false;
    else if (arg === '--no-archive') options.archive = false;
    else if (arg === '-h' || arg === '--help') options.help = true;
    else if (arg === '-v' || arg === '--version') options.version = true;
    else throw new Error(`Unknown option ${arg}. Try --help.`);
  }
  if (options.year !== undefined && !(Number.isInteger(options.year) && options.year > 2000 && options.year < 3000)) throw new Error('--year needs a four-digit year');
  if (!(Number.isInteger(options.port) && options.port > 0 && options.port < 65536)) throw new Error('--port needs a port number');
  return options;
}

function openBrowser(url) {
  const [command, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try {
    spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch {
    /* no browser to open: the address is printed anyway */
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return console.log(HELP);
  const { buildWrapped, VERSION } = await import('../src/wrapped.mjs');
  if (options.version) return console.log(VERSION);

  if (options.json) {
    // A long scan should not look like a hang. Progress goes to the terminal only, never into the JSON.
    const line = (text) => process.stderr.isTTY && process.stderr.write(`\r\x1b[K${text}`);
    const payload = await buildWrapped({ ...options, onProgress: ({ step, done, total }) => line(total ? `${step}, ${done} of ${total}` : step) });
    line('');
    return console.log(JSON.stringify(payload, null, 2));
  }

  const { createServer, listen } = await import('../src/server.mjs');
  const server = createServer({ demo: Boolean(options.demo), build: (extra) => buildWrapped({ ...options, ...extra }) });
  const port = await listen(server, options.port);
  const url = `http://127.0.0.1:${port}/`;
  console.log(`CuckCode Wrapped is at ${url}`);
  console.log('Press Ctrl+C to stop.');
  if (options.open) openBrowser(url);
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exit(1);
});
