// Perfiles de jugador sin registro: nombre + estadísticas, ligados a una cookie de sesión.
// Se guardan en un archivo JSON (DATA_DIR/profiles.json). En Railway monta un Volume en
// DATA_DIR para que no se borren en cada despliegue.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validColor, validPiece } from '../public/js/config.js';

export const COOKIE = 'sye3d_session';
const START_POINTS = 100;
const SAVE_DELAY = 500;

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const nameKey = n => n.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
export const cleanProfileName = n => String(n ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 14);

export class ProfileStore {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'profiles.json');
    this.byId = new Map();
    this.byToken = new Map();   // sha256(token) -> perfil
    this.byName = new Map();    // nombre normalizado -> perfil
    this.saveTimer = null;
    this.load();
  }

  load() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      if (!fs.existsSync(this.file)) return;
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const p of data.profiles || []) this.index(p);
      console.log(`👤 ${this.byId.size} perfiles cargados de ${this.file}`);
    } catch (err) {
      console.error('No se pudieron cargar los perfiles:', err.message);
    }
  }

  index(p) {
    this.byId.set(p.id, p);
    this.byToken.set(p.tokenHash, p);
    this.byName.set(nameKey(p.name), p);
  }

  /** Guarda con un pequeño retraso, escribiendo a un temporal y renombrando (atómico). */
  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), SAVE_DELAY);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, profiles: [...this.byId.values()] }));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('No se pudieron guardar los perfiles:', err.message);
    }
  }

  fromToken(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    return this.byToken.get(sha(token)) || null;
  }

  fromCookieHeader(header) {
    return this.fromToken(parseCookies(header)[COOKIE]);
  }

  /** Valida un nombre. `self`: el perfil que lo quiere (puede conservar el suyo). Devuelve { name } o { error }. */
  checkName(rawName, self = null) {
    const name = cleanProfileName(rawName);
    if (name.length < 2) return { error: 'El nombre debe tener al menos 2 letras.' };
    if (/^(cpu|bot)\b/i.test(name)) return { error: 'Ese nombre está reservado para los bots.' };
    const owner = this.byName.get(nameKey(name));
    if (owner && owner !== self) return { error: `El nombre "${name}" ya está en uso. Elige otro.` };
    return { name };
  }

  /** Cambia el nombre de un perfil (conserva puntos, juegos y ganadas). */
  rename(profile, rawName) {
    const r = this.checkName(rawName, profile);
    if (r.error) return r;
    if (r.name === profile.name) return { profile };
    this.byName.delete(nameKey(profile.name));
    profile.name = r.name;
    this.byName.set(nameKey(r.name), profile);
    this.save();
    return { profile };
  }

  /** Crea un perfil nuevo. Devuelve { profile, token } o { error }. */
  create(rawName) {
    const check = this.checkName(rawName);
    if (check.error) return check;
    const { name } = check;
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const profile = {
      id: crypto.randomUUID(),
      tokenHash: sha(token),
      name,
      gamesPlayed: 0,
      wins: 0,
      points: START_POINTS,
      createdAt: now,
      lastSeen: now,
    };
    this.index(profile);
    this.save();
    return { profile, token };
  }

  /** Guarda el color y la ficha favoritos del jugador. */
  setPrefs(profile, { color, piece }) {
    const c = validColor(color);
    if (c != null) profile.color = c;
    if (piece) profile.piece = validPiece(piece);
    this.save();
  }

  touch(profile) {
    profile.lastSeen = Date.now();
    this.save();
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
      out.push({ profileId: p.id, earned, profile: publicProfile(p) });
    }
    if (out.length) this.save();
    return out;
  }

  leaderboard(limit = 10) {
    return [...this.byId.values()]
      .sort((a, b) => b.points - a.points || b.wins - a.wins || a.createdAt - b.createdAt)
      .slice(0, limit)
      .map(publicProfile);
  }
}

/** Lo que se le puede mostrar a cualquiera (sin token). */
export function publicProfile(p) {
  return { name: p.name, gamesPlayed: p.gamesPlayed, wins: p.wins, points: p.points, color: p.color ?? null, piece: p.piece ?? 'pawn' };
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
