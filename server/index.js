// Servidor HTTP + WebSocket para Serpientes y Escaleras 3D.
// Sin dependencias: sólo Node.js 18+.  Uso: node server/index.js
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachWebSocket } from './ws.js';
import { Lobby } from './lobby.js';
import { ProfileStore, publicProfile, COOKIE } from './profiles.js';

const PORT = Number(process.env.PORT) || 4000;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
// Carpeta de datos persistentes (perfiles). En Railway: monta un Volume y pon DATA_DIR=/data
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;   // 1 año

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

const profiles = new ProfileStore(DATA_DIR);
const lobby = new Lobby(profiles);

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};

/** Rechaza peticiones que vienen de otro sitio (el Origin no coincide con el Host). */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

function readJson(req, limit = 2048) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('demasiado grande')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('JSON inválido')); }
    });
    req.on('error', reject);
  });
}

function sessionCookie(req, token) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** /api/session → GET: perfil de esta cookie · POST {name}: crear perfil y cookie · PATCH {name}: cambiar nombre */
async function handleSession(req, res) {
  if (!sameOrigin(req)) return json(res, 403, { error: 'Origen no permitido' });
  const current = profiles.fromCookieHeader(req.headers.cookie);
  if (req.method === 'GET') {
    if (current) profiles.touch(current);
    return json(res, 200, { profile: current ? publicProfile(current) : null });
  }
  if (req.method === 'POST') {
    if (current) return json(res, 200, { profile: publicProfile(current) });
    let body;
    try { body = await readJson(req); } catch (e) { return json(res, 400, { error: e.message }); }
    const r = profiles.create(body.name);
    if (r.error) return json(res, 409, { error: r.error });
    console.log(`👤 nuevo perfil: ${r.profile.name}`);
    return json(res, 201, { profile: publicProfile(r.profile) }, { 'Set-Cookie': sessionCookie(req, r.token) });
  }
  if (req.method === 'PATCH') {
    // cambiar el nombre del perfil de esta cookie
    if (!current) return json(res, 401, { error: 'No tienes perfil en este dispositivo.' });
    let body;
    try { body = await readJson(req); } catch (e) { return json(res, 400, { error: e.message }); }
    const before = current.name;
    const r = profiles.rename(current, body.name);
    if (r.error) return json(res, 409, { error: r.error });
    if (before !== current.name) console.log(`👤 ${before} ahora se llama ${current.name}`);
    lobby.profileRenamed(current);
    return json(res, 200, { profile: publicProfile(current) });
  }
  return json(res, 405, { error: 'Método no permitido' });
}

const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch {
    res.writeHead(400).end();
    return;
  }
  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, online: lobby.clients.size, rooms: lobby.rooms.size }));
    return;
  }
  if (pathname === '/api/session') {
    handleSession(req, res).catch(() => json(res, 500, { error: 'Error interno' }));
    return;
  }
  if (pathname === '/api/leaderboard') {
    return json(res, 200, { top: profiles.leaderboard(20) });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  if (pathname.endsWith('/')) pathname += 'index.html';
  const file = path.resolve(PUBLIC, '.' + pathname);
  if (!file.startsWith(PUBLIC + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('No encontrado');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': pathname.endsWith('.html') ? 'no-cache' : 'public, max-age=300',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
});

attachWebSocket(server, '/ws', (ws, req) => {
  if (!sameOrigin(req)) return ws.terminate();
  // la cookie de sesión viaja en la petición de conexión del WebSocket
  lobby.connect(ws, profiles.fromCookieHeader(req.headers.cookie));
});

// guardar perfiles pendientes antes de apagar (Railway manda SIGTERM al redesplegar)
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { profiles.saveNow(); process.exit(0); });
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🐍 Serpientes y Escaleras 3D escuchando en http://localhost:${PORT}`);
});
