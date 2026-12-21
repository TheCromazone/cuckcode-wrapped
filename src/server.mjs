// A tiny local web server: the page, the last scan as JSON, and a scan you
// can watch. Bound to this machine only; nothing is sent anywhere.

import fs from 'node:fs';
import http from 'node:http';

const PUBLIC = new URL('../public/', import.meta.url);
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/wrapped.css': ['wrapped.css', 'text/css; charset=utf-8'],
  '/wrapped.js': ['wrapped.js', 'text/javascript; charset=utf-8'],
  '/field.js': ['field.js', 'text/javascript; charset=utf-8'],
  '/share.js': ['share.js', 'text/javascript; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

/**
 * `build({ demo, onProgress })` produces a payload. One scan runs at a time;
 * a second request while one is running watches the same scan.
 */
export function createServer({ build, demo = false }) {
  const last = new Map(); // 'real' | 'demo' -> payload
  const running = new Map(); // 'real' | 'demo' -> { promise, watchers }

  const scan = (kind) => {
    let job = running.get(kind);
    if (job) return job;
    const watchers = new Set();
    job = { watchers, progress: null };
    job.promise = build({
      demo: kind === 'demo',
      onProgress: (progress) => {
        job.progress = progress;
        for (const watcher of watchers) watcher(progress);
      },
    })
      .then((payload) => {
        // `forced` tells the page that this server only has sample data to give.
        const { stats, ...rest } = payload;
        const shown = { ...rest, meta: { ...rest.meta, forced: demo } };
        last.set(kind, shown);
        return shown;
      })
      .finally(() => running.delete(kind));
    running.set(kind, job);
    return job;
  };

  const server = http.createServer(async (req, res) => {
    const { port } = server.address();
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const send = (status, type, body) => {
      res.writeHead(status, { ...HEADERS, 'Content-Type': type });
      res.end(body);
    };
    // Only this machine's own browser tabs may talk to us (no DNS rebinding, no other sites).
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
    const site = req.headers['sec-fetch-site'];
    const origin = req.headers.origin;
    if (!hosts.includes(req.headers.host) || (site && site !== 'same-origin' && site !== 'none') || (origin && !hosts.includes(origin.replace(/^https?:\/\//, '')))) {
      return send(403, 'text/plain; charset=utf-8', 'Forbidden');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain; charset=utf-8', 'Method not allowed');
    const kind = demo || url.searchParams.get('demo') === '1' ? 'demo' : 'real';

    try {
      if (url.pathname === '/api/wrapped') {
        const payload = last.get(kind) || (await scan(kind).promise);
        return send(200, 'application/json; charset=utf-8', JSON.stringify(payload));
      }
      if (url.pathname === '/api/scan') {
        res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
        const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        // Reloading the page replays the last scan; only a rescan reads everything again.
        if (last.has(kind) && !running.has(kind) && !url.searchParams.has('fresh')) {
          emit('done', last.get(kind));
          return res.end();
        }
        const job = scan(kind);
        const watcher = (progress) => emit('progress', progress);
        job.watchers.add(watcher);
        if (job.progress) watcher(job.progress);
        req.on('close', () => job.watchers.delete(watcher));
        try {
          emit('done', await job.promise);
        } catch (error) {
          emit('failed', { message: String(error?.message || error).slice(0, 300) });
        }
        return res.end();
      }
      const file = FILES[url.pathname];
      if (!file) return send(404, 'text/plain; charset=utf-8', 'Not found');
      return send(200, file[1], fs.readFileSync(new URL(file[0], PUBLIC)));
    } catch (error) {
      return send(500, 'text/plain; charset=utf-8', String(error?.message || error).slice(0, 300));
    }
  });
  return server;
}

/** Listen on `port`, or the next free one after it. Resolves with the port used. */
export function listen(server, port, attempts = 20) {
  return new Promise((resolve, reject) => {
    const attempt = (candidate, left) => {
      server.once('error', (error) => {
        if (error.code === 'EADDRINUSE' && left > 0) attempt(candidate + 1, left - 1);
        else reject(error);
      });
      server.listen(candidate, '127.0.0.1', () => resolve(server.address().port));
    };
    attempt(port, attempts);
  });
}
