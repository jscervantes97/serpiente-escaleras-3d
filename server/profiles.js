// Perfiles de jugador: nombre + contraseña, ligados a una cookie de sesión.
// Se guardan con el almacenamiento de store.js (MongoDB si hay MONGO_URL; si no, archivos en DATA_DIR).
// La contraseña nunca se guarda tal cual: se guarda su hash (scrypt con sal).
import crypto from 'node:crypto';
import { validColor, validPiece, REACTION_MAX, MY_PHRASES_MAX } from '../public/js/config.js';

export const COOKIE = 'sye3d_session';
const START_POINTS = 100;
const MAX_SESSIONS = 10;          // dispositivos con la sesión abierta a la vez
export const PASS_MIN = 4;
export const PASS_MAX = 64;

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const nameKey = n => n.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
export const cleanProfileName = n => String(n ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 14);

const hashPassword = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  ({ salt, hash: crypto.scryptSync(pw, salt, 32).toString('hex') });
function checkPassword(pw, pass) {
  if (!pass?.salt || !pass?.hash) return false;
  const a = Buffer.from(hashPassword(pw, pass.salt).hash, 'hex');
  const b = Buffer.from(pass.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const validPassword = pw => typeof pw === 'string' && pw.length >= PASS_MIN && pw.length <= PASS_MAX;

export class ProfileStore {
  /** store: almacenamiento abierto con openStore() */
  constructor(store) {
    this.store = store;
    this.byId = new Map();
    this.byToken = new Map();   // sha256(token) -> perfil
    this.byName = new Map();    // nombre normalizado -> perfil
  }

  async init() {
    for (const p of await this.store.loadProfiles()) {
      // perfiles de antes: una sola sesión (tokenHash) → lista de sesiones
      if (!p.tokenHashes) p.tokenHashes = p.tokenHash ? [p.tokenHash] : [];
      delete p.tokenHash;
      this.index(p);
    }
    console.log(`👤 ${this.byId.size} perfiles cargados`);
  }

  index(p) {
    this.byId.set(p.id, p);
    p.tokenHashes.forEach(h => this.byToken.set(h, p));
    this.byName.set(nameKey(p.name), p);
  }

  save(p) { this.store.saveProfile(p); }
  saveNow() { return this.store.flush(); }

  fromToken(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    return this.byToken.get(sha(token)) || null;
  }

  fromCookieHeader(header) {
    return this.fromToken(parseCookies(header)[COOKIE]);
  }

  byNameOf(name) { return this.byName.get(nameKey(cleanProfileName(name))) || null; }

  /** Valida un nombre. `self`: el perfil que lo quiere (puede conservar el suyo). Devuelve { name } o { error }. */
  checkName(rawName, self = null) {
    const name = cleanProfileName(rawName);
    if (name.length < 2) return { error: 'El nombre debe tener al menos 2 letras.' };
    if (/^(cpu|bot)\b/i.test(name)) return { error: 'Ese nombre está reservado para los bots.' };
    const owner = this.byName.get(nameKey(name));
    if (owner && owner !== self) return { error: `El nombre "${name}" ya está en uso. Elige otro.` };
    return { name };
  }

  /** Nueva sesión (cookie) para el perfil; guarda sólo el hash del token. */
  newSession(profile) {
    const token = crypto.randomBytes(32).toString('base64url');
    const h = sha(token);
    profile.tokenHashes.push(h);
    while (profile.tokenHashes.length > MAX_SESSIONS) this.byToken.delete(profile.tokenHashes.shift());
    this.byToken.set(h, profile);
    profile.lastSeen = Date.now();
    this.save(profile);
    return token;
  }

  /** Cierra la sesión de este token (los demás dispositivos siguen dentro). */
  logout(token) {
    const p = this.fromToken(token);
    if (!p) return;
    const h = sha(token);
    p.tokenHashes = p.tokenHashes.filter(x => x !== h);
    this.byToken.delete(h);
    this.save(p);
  }

  /** Cambia el nombre de un perfil (conserva puntos, juegos y ganadas). */
  rename(profile, rawName) {
    const r = this.checkName(rawName, profile);
    if (r.error) return r;
    if (r.name === profile.name) return { profile };
    this.byName.delete(nameKey(profile.name));
    profile.name = r.name;
    this.byName.set(nameKey(r.name), profile);
    this.save(profile);
    return { profile };
  }

  /** Crea una cuenta con nombre y contraseña. Devuelve { profile, token } o { error }. */
  register(rawName, password) {
    const check = this.checkName(rawName);
    if (check.error) return check;
    if (!validPassword(password)) return { error: `La contraseña debe tener de ${PASS_MIN} a ${PASS_MAX} caracteres.` };
    const now = Date.now();
    const profile = {
      id: crypto.randomUUID(),
      name: check.name,
      pass: hashPassword(password),
      tokenHashes: [],
      gamesPlayed: 0,
      wins: 0,
      points: START_POINTS,
      createdAt: now,
      lastSeen: now,
    };
    this.index(profile);
    const token = this.newSession(profile);
    return { profile, token };
  }

  /**
   * Entra con nombre y contraseña. Un perfil de antes (sin contraseña) no se puede abrir así:
   * su dueño, desde el dispositivo donde lo creó (ya tiene la sesión), le pone contraseña primero.
   */
  login(rawName, password) {
    const p = this.byNameOf(rawName);
    if (!validPassword(password)) return { error: `La contraseña debe tener de ${PASS_MIN} a ${PASS_MAX} caracteres.` };
    if (!p) return { error: 'No existe un jugador con ese nombre. ¿Quieres crear la cuenta?' };
    if (!p.pass) return { error: 'Esa cuenta todavía no tiene contraseña: entra desde el dispositivo donde la creaste y ponle una en tu perfil.' };
    if (!checkPassword(password, p.pass)) return { error: 'Contraseña incorrecta.' };
    const token = this.newSession(p);
    return { profile: p, token };
  }

  /** Cambia la contraseña (pide la actual). */
  changePassword(profile, current, next) {
    if (profile.pass && !checkPassword(String(current ?? ''), profile.pass)) return { error: 'La contraseña actual no es correcta.' };
    if (!validPassword(next)) return { error: `La contraseña nueva debe tener de ${PASS_MIN} a ${PASS_MAX} caracteres.` };
    profile.pass = hashPassword(next);
    this.save(profile);
    return { profile };
  }

  /** Guarda los mensajes personalizados del chat (hasta MY_PHRASES_MAX, de REACTION_MAX letras, sin repetir). */
  setPhrases(profile, list) {
    if (!Array.isArray(list)) return { error: 'Lista de mensajes inválida.' };
    const seen = new Set();
    const phrases = [];
    for (const raw of list) {
      const t = String(raw ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, REACTION_MAX);
      const k = t.toLowerCase();
      if (!t || seen.has(k)) continue;
      seen.add(k);
      phrases.push(t);
      if (phrases.length >= MY_PHRASES_MAX) break;
    }
    profile.phrases = phrases;
    this.save(profile);
    return { profile };
  }

  /** Guarda el color y la ficha favoritos del jugador. */
  setPrefs(profile, { color, piece }) {
    const c = validColor(color);
    if (c != null) profile.color = c;
    if (piece) profile.piece = validPiece(piece);
    this.save(profile);
  }

  touch(profile) {
    profile.lastSeen = Date.now();
    this.save(profile);
  }

  /**
   * Registra el resultado de una partida en línea.
   * results: [{ profileId, finalPos, won }]  → suma puntos = casilla final.
   */
  recordGame(results) {
    const out = [];
    for (const r of results) {
      const p = this.byId.get(r.profileId);
      if (!p) continue;
      const earned = Math.max(0, Math.round(r.finalPos));
      p.gamesPlayed++;
      if (r.won) p.wins++;
      p.points += earned;
      p.lastSeen = Date.now();
      this.save(p);
      out.push({ profileId: p.id, earned, profile: publicProfile(p) });
    }
    return out;
  }

  leaderboard(limit = 10) {
    return [...this.byId.values()]
      .sort((a, b) => b.points - a.points || b.wins - a.wins || a.createdAt - b.createdAt)
      .slice(0, limit)
      .map(publicProfile);
  }
}

/** Lo que se le puede mostrar a cualquiera (sin token ni contraseña). */
export function publicProfile(p) {
  return {
    name: p.name, gamesPlayed: p.gamesPlayed, wins: p.wins, losses: Math.max(0, p.gamesPlayed - p.wins),
    points: p.points, color: p.color ?? null, piece: p.piece ?? 'pawn',
  };
}

/** Lo que ve el propio dueño (además sabe si ya tiene contraseña). */
export function ownProfile(p) {
  return { ...publicProfile(p), hasPassword: !!p.pass, phrases: p.phrases || [] };
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* cookie malformada */ }
  }
  return out;
}
