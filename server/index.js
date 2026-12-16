// Servidor HTTP + WebSocket para Serpientes y Escaleras 3D.
// Node.js 18+.  Uso: node server/index.js
// Datos: con MONGO_URL se guardan en MongoDB (driver "mongodb"); sin ella, en archivos JSON en DATA_DIR.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachWebSocket } from './ws.js';
import { Lobby } from './lobby.js';
import { ProfileStore, ownProfile, parseCookies, COOKIE } from './profiles.js';
import { openStore } from './store.js';
import { computeStats } from './stats.js';

// variables de un archivo .env (opcional; en Railway se ponen en Variables)
try {
  const envFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
      if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
} catch { /* sin .env */ }

const PORT = Number(process.env.PORT) || 4000;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
// Carpeta de datos (si no hay MongoDB). En Railway: monta un Volume y pon DATA_DIR=/data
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

// MongoDB: MONGO_URL (Railway la pone sola al conectar el servicio de MongoDB; en local, la del docker-compose)
const MONGO_URL = process.env.MONGO_URL || process.env.MONGODB_URI || '';
let store, profiles, lobby;
try {
  store = await openStore({ mongoUrl: MONGO_URL, dataDir: DATA_DIR });
} catch (err) {
  console.error(`❌ ${err.message}`);
  if (/conectar a MongoDB/.test(err.message)) {
    console.error('   Revisa MONGO_URL (¿está prendido el contenedor? docker compose up -d) o quítala para guardar en archivos.');
  } else {
    // p. ej. el driver de MongoDB 7 necesita Node 20.19 o más nuevo
    console.error(`   Falló al cargar el driver de MongoDB con Node ${process.version}. Revisa que la versión de Node sea la de "engines" en package.json (22.x).`);
  }
  process.exit(1);
}
profiles = new ProfileStore(store);
await profiles.init();
lobby = new Lobby(profiles);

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

function sessionCookie(req, token, maxAge = COOKIE_MAX_AGE) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

// límite sencillo de intentos de entrar (por IP) para que no se puedan adivinar contraseñas a lo bruto
const attempts = new Map();
function tooManyAttempts(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now();
  const a = attempts.get(ip) || { n: 0, t: now };
  if (now - a.t > 10 * 60 * 1000) { a.n = 0; a.t = now; }
  a.n++;
  attempts.set(ip, a);
  if (attempts.size > 5000) attempts.clear();
  return a.n > 20;
}

/**
 * /api/session
 *   GET                                   perfil de esta cookie
 *   POST {mode:'register'|'login', name, password}   crear cuenta o entrar (pone la cookie)
 *   PATCH {name} | {password, current} | {phrases:[…]}   cambiar nombre, contraseña o mensajes del chat
 *   DELETE                                cerrar sesión en este dispositivo
 */
async function handleSession(req, res) {
  if (!sameOrigin(req)) return json(res, 403, { error: 'Origen no permitido' });
  const current = profiles.fromCookieHeader(req.headers.cookie);
  if (req.method === 'GET') {
    if (current) profiles.touch(current);
    return json(res, 200, { profile: current ? ownProfile(current) : null });
  }
  if (req.method === 'DELETE') {
    profiles.logout(parseCookies(req.headers.cookie)[COOKIE]);
    return json(res, 200, { profile: null }, { 'Set-Cookie': sessionCookie(req, '', 0) });
  }
  let body;
  try { body = await readJson(req, 8192); } catch (e) { return json(res, 400, { error: e.message }); }
  if (req.method === 'POST') {
    if (tooManyAttempts(req)) return json(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' });
    const r = body.mode === 'register' ? profiles.register(body.name, body.password) : profiles.login(body.name, body.password);
    if (r.error) return json(res, body.mode === 'register' ? 409 : 401, { error: r.error });
    console.log(`👤 ${body.mode === 'register' ? 'nueva cuenta' : 'entró'}: ${r.profile.name}`);
    return json(res, body.mode === 'register' ? 201 : 200, { profile: ownProfile(r.profile) }, { 'Set-Cookie': sessionCookie(req, r.token) });
  }
  if (req.method === 'PATCH') {
    if (!current) return json(res, 401, { error: 'Primero entra a tu cuenta.' });
    if (Array.isArray(body.phrases)) {
      // mensajes personalizados del chat
      const r = profiles.setPhrases(current, body.phrases);
      if (r.error) return json(res, 400, { error: r.error });
      lobby.profileRenamed(current);   // las otras pestañas abiertas reciben los mensajes nuevos
      return json(res, 200, { profile: ownProfile(current) });
    }
    if (typeof body.password === 'string') {
      const r = profiles.changePassword(current, body.current, body.password);
      if (r.error) return json(res, 400, { error: r.error });
      return json(res, 200, { profile: ownProfile(current) });
    }
    const before = current.name;
    const r = profiles.rename(current, body.name);
    if (r.error) return json(res, 409, { error: r.error });
    if (before !== current.name) console.log(`👤 ${before} ahora se llama ${current.name}`);
    lobby.profileRenamed(current);
    return json(res, 200, { profile: ownProfile(current) });
  }
  return json(res, 405, { error: 'Método no permitido' });
}

/** /api/stats → estadísticas del jugador de esta cookie (partidas en línea guardadas). */
async function handleStats(req, res) {
  if (!sameOrigin(req)) return json(res, 403, { error: 'Origen no permitido' });
  const me = profiles.fromCookieHeader(req.headers.cookie);
  if (!me) return json(res, 401, { error: 'Primero entra a tu cuenta.' });
  const matches = await store.matchesOf(me.id);
  const stats = computeStats(me.id, matches, id => profiles.byId.get(id)?.name);
  return json(res, 200, { profile: ownProfile(me), stats, storage: store.kind });
}

const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch {
    res.writeHead(400).end();
    return;
  }
  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, online: lobby.clients.size, rooms: lobby.rooms.size, storage: store.kind }));
    return;
  }
  if (pathname === '/api/session') {
    handleSession(req, res).catch(() => json(res, 500, { error: 'Error interno' }));
    return;
  }
  if (pathname === '/api/stats') {
    handleStats(req, res).catch(err => { console.error(err); json(res, 500, { error: 'Error interno' }); });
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
  process.on(sig, async () => {
    try { await store.close(); } catch (err) { console.error(err.message); }
    process.exit(0);
  });
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🐍 Serpientes y Escaleras 3D escuchando en http://localhost:${PORT}`);
});
