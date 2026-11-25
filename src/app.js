import http from 'node:http';
import path from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createAuth, SESSION_MS } from './auth.js';
import { createStore, MAX_CONTENT } from './store.js';

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const COOKIE = 'jw_session';
const MAX_BODY = 8 * 1024 * 1024;

const HTML = 'text/html; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';
// Everything the browser may fetch, listed explicitly: a URL never becomes a
// filesystem path. [file in public/, content type, needs login]
const ASSETS = {
  '/': ['index.html', HTML, true],
  '/login': ['login.html', HTML, false],
  '/style.css': ['style.css', 'text/css; charset=utf-8', false],
  '/theme.js': ['theme.js', JS, false],
  '/app.js': ['app.js', JS, true],
  '/login.js': ['login.js', JS, false],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml', false],
  '/fonts/literata-latin-400-normal.woff2': ['fonts/literata-latin-400-normal.woff2', 'font/woff2', false],
  '/fonts/literata-latin-ext-400-normal.woff2': ['fonts/literata-latin-ext-400-normal.woff2', 'font/woff2', false],
  '/fonts/literata-cyrillic-400-normal.woff2': ['fonts/literata-cyrillic-400-normal.woff2', 'font/woff2', false],
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; " +
    "connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function createApp({ dataDir }) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const auth = await createAuth(dataDir);
  const store = createStore(dataDir);
  const assets = await loadAssets();

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!(err instanceof HttpError)) console.error(err);
      if (res.headersSent) return res.destroy();
      const status = err instanceof HttpError ? err.status : 500;
      sendJson(res, status, { error: status === 500 ? 'Something went wrong' : err.message });
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.auth = auth;
  return server;

  async function handle(req, res) {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      throw new HttpError(400, 'Bad request');
    }
    const token = readCookie(req.headers.cookie, COOKIE);
    const userId = token ? await auth.userFor(token) : null;

    if (pathname.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
      return api(req, res, pathname, token, userId);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    const asset = assets.get(pathname);
    if (!asset) throw new HttpError(404, 'Not found');
    if (asset.private && !userId) return redirect(res, '/login');
    if (pathname === '/login' && userId) return redirect(res, '/');
    res.writeHead(200, {
      'Content-Type': asset.type,
      'Content-Length': asset.body.length,
      'Cache-Control': asset.type === 'font/woff2' ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : asset.body);
  }

  async function api(req, res, pathname, token, userId) {
    const { method } = req;
    if (method !== 'GET' && method !== 'HEAD') refuseCrossSite(req);

    if (pathname === '/api/login') {
      if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
      const { username, password } = await readBody(req);
      if (typeof username !== 'string' || typeof password !== 'string' || username.length > 64 || password.length > 1024) {
        throw new HttpError(400, 'Username and password are required');
      }
      const result = await auth.login(username, password);
      if (result.retryAfter) {
        res.setHeader('Retry-After', String(result.retryAfter));
        return sendJson(res, 429, { error: 'Too many attempts', retryAfter: result.retryAfter });
      }
      if (!result.token) throw new HttpError(401, 'Wrong username or password');
      res.setHeader('Set-Cookie', sessionCookie(result.token, SESSION_MS / 1000));
      return sendEmpty(res, 204);
    }

    if (pathname === '/api/logout') {
      if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
      if (token) await auth.logout(token);
      res.setHeader('Set-Cookie', sessionCookie('', 0));
      return sendEmpty(res, 204);
    }

    if (!userId) throw new HttpError(401, 'Not logged in');

    if (pathname === '/api/files') {
      if (method === 'GET') return sendJson(res, 200, await store.list(userId));
      if (method === 'POST') {
        const { content } = await readBody(req);
        checkContent(content);
        return sendJson(res, 201, await store.create(userId, content));
      }
      throw new HttpError(405, 'Method not allowed');
    }

    const match = /^\/api\/files\/([^/]+)$/.exec(pathname);
    if (match) {
      const id = match[1];
      if (method === 'GET') {
        const file = await store.get(userId, id);
        if (!file) throw new HttpError(404, 'No such file');
        return sendJson(res, 200, file);
      }
      if (method === 'PUT') {
        const { content, version } = await readBody(req);
        checkContent(content);
        if (!Number.isInteger(version)) throw new HttpError(400, 'version is required');
        const result = await store.update(userId, id, content, version);
        if (result.status === 'missing') throw new HttpError(404, 'No such file');
        if (result.status === 'conflict') {
          return sendJson(res, 409, { error: 'Changed elsewhere since you opened it', current: result.meta });
        }
        return sendJson(res, 200, result.meta);
      }
      throw new HttpError(405, 'Method not allowed');
    }

    throw new HttpError(404, 'Not found');
  }
}

async function loadAssets() {
  const assets = new Map();
  for (const [url, [file, type, isPrivate]] of Object.entries(ASSETS)) {
    assets.set(url, { body: await readFile(path.join(PUBLIC, file)), type, private: isPrivate });
  }
  return assets;
}

// Cookies are SameSite=Strict already; on top of that, writes must be JSON
// (an HTML form on another site can't send that) and, when the browser says
// where the request came from, it must be this same site.
function refuseCrossSite(req) {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
    throw new HttpError(415, 'Expected application/json');
  }
  const origin = req.headers.origin;
  if (origin === undefined) return;
  let host;
  try {
    host = new URL(origin).host;
  } catch {
    throw new HttpError(403, 'Cross-site request refused');
  }
  if (host !== req.headers.host) throw new HttpError(403, 'Cross-site request refused');
}

function checkContent(content) {
  if (typeof content !== 'string') throw new HttpError(400, 'content must be text');
  if (content.length > MAX_CONTENT) throw new HttpError(413, 'File is too large');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return reject(new HttpError(413, 'Request is too large'));
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        resolve(value);
      } catch {
        reject(new HttpError(400, 'Body must be a JSON object'));
      }
    });
    req.on('error', reject);
  });
}

function readCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

function sessionCookie(value, maxAgeSeconds) {
  return `${COOKIE}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`;
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Content-Length': 0 });
  res.end();
}

function sendEmpty(res, status) {
  res.writeHead(status);
  res.end();
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
