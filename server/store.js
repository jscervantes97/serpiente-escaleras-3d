// Persistencia: perfiles y partidas guardadas.
//  - Con MONGO_URL (Docker local o MongoDB de Railway) se guarda en MongoDB.
//  - Sin MONGO_URL se guarda en archivos JSON en DATA_DIR (como antes), así se puede jugar sin base de datos.
// El resto del servidor sólo usa esta interfaz:
//   loadProfiles() · saveProfile(p) · addMatch(m) · matchesOf(profileId, limit?) · flush() · close()
import fs from 'node:fs';
import path from 'node:path';

const SAVE_DELAY = 400;

/* ---------------- Archivos JSON ---------------- */
class FileStore {
  constructor(dir) {
    this.kind = 'archivo';
    this.dir = dir;
    this.profilesFile = path.join(dir, 'profiles.json');
    this.matchesFile = path.join(dir, 'matches.json');
    this.profiles = new Map();
    this.matches = [];
    this.timer = null;
  }

  async init() {
    fs.mkdirSync(this.dir, { recursive: true });
    const read = f => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
    try { (read(this.profilesFile)?.profiles || []).forEach(p => this.profiles.set(p.id, p)); } catch (e) { console.error('No se pudieron leer los perfiles:', e.message); }
    try { this.matches = read(this.matchesFile)?.matches || []; } catch (e) { console.error('No se pudieron leer las partidas:', e.message); }
    console.log(`💾 Guardando en archivos (${this.dir}): ${this.profiles.size} perfiles, ${this.matches.length} partidas`);
  }

  async loadProfiles() { return [...this.profiles.values()]; }
  saveProfile(p) { this.profiles.set(p.id, p); this.later(); }
  async addMatch(m) { this.matches.push(m); this.later(); }
  async matchesOf(profileId, limit = 0) {
    const list = this.matches.filter(m => m.players.some(x => x.profileId === profileId)).sort((a, b) => b.endedAt - a.endedAt);
    return limit ? list.slice(0, limit) : list;
  }

  later() { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), SAVE_DELAY); }

  /** Escribe a un temporal y renombra (atómico). */
  async flush() {
    clearTimeout(this.timer);
    const write = (file, data) => {
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file);
    };
    try {
      write(this.profilesFile, { version: 2, profiles: [...this.profiles.values()] });
      write(this.matchesFile, { version: 1, matches: this.matches });
    } catch (e) {
      console.error('No se pudieron guardar los datos:', e.message);
    }
  }

  async close() { await this.flush(); }
}

/* ---------------- MongoDB ---------------- */
class MongoStore {
  constructor(url, dataDir) {
    this.kind = 'mongodb';
    this.url = url;
    this.dataDir = dataDir;
    this.dirty = new Map();   // perfiles por guardar (se juntan para no escribir en cada cambio)
    this.timer = null;
  }

  async init() {
    const { MongoClient } = await import('mongodb');
    this.client = new MongoClient(this.url, { serverSelectionTimeoutMS: 8000 });
    let tries = 0;
    for (;;) {
      try { await this.client.connect(); break; } catch (e) {
        if (++tries >= 5) throw new Error(`No se pudo conectar a MongoDB (${e.message})`);
        console.log(`⏳ Esperando a MongoDB… (${tries})`);
        await new Promise(r => setTimeout(r, 2000));
      }
    }
    // la base de datos es la de la URL (…/sye3d); si la URL no trae una, se usa "sye3d"
    const db = this.client.db(process.env.MONGO_DB || undefined);
    this.db = db.databaseName === 'test' ? this.client.db('sye3d') : db;
    this.profiles = this.db.collection('profiles');
    this.matches = this.db.collection('matches');
    await this.profiles.createIndex({ id: 1 }, { unique: true });
    await this.matches.createIndex({ 'players.profileId': 1, endedAt: -1 });
    await this.importFiles();
    console.log(`🍃 Conectado a MongoDB (base "${this.db.databaseName}")`);
  }

  /** La primera vez (colecciones vacías) copia lo que había en DATA_DIR: profiles.json y matches.json. */
  async importFiles() {
    const copy = async (coll, file, key) => {
      if (await coll.estimatedDocumentCount()) return;
      const full = path.join(this.dataDir, file);
      if (!fs.existsSync(full)) return;
      try {
        const list = JSON.parse(fs.readFileSync(full, 'utf8'))[key] || [];
        if (list.length) {
          await coll.insertMany(list.map(x => ({ ...x })), { ordered: false });
          console.log(`🍃 ${list.length} ${key === 'profiles' ? 'perfiles' : 'partidas'} importados de ${full}`);
        }
      } catch (e) {
        console.error(`No se pudo importar ${full}:`, e.message);
      }
    };
    await copy(this.profiles, 'profiles.json', 'profiles');
    await copy(this.matches, 'matches.json', 'matches');
  }

  async loadProfiles() {
    return (await this.profiles.find({}, { projection: { _id: 0 } }).toArray());
  }

  saveProfile(p) {
    this.dirty.set(p.id, p);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), SAVE_DELAY);
  }

  async addMatch(m) {
    try { await this.matches.insertOne({ ...m }); } catch (e) { console.error('No se pudo guardar la partida:', e.message); }
  }

  async matchesOf(profileId, limit = 0) {
    let cur = this.matches.find({ 'players.profileId': profileId }, { projection: { _id: 0 } }).sort({ endedAt: -1 });
    if (limit) cur = cur.limit(limit);
    return cur.toArray();
  }

  async flush() {
    clearTimeout(this.timer);
    if (!this.dirty.size) return;
    const list = [...this.dirty.values()];
    this.dirty.clear();
    try {
      await this.profiles.bulkWrite(list.map(p => {
        const { _id, ...doc } = p;
        return { updateOne: { filter: { id: p.id }, update: { $set: doc }, upsert: true } };
      }), { ordered: false });
    } catch (e) {
      console.error('No se pudieron guardar los perfiles en MongoDB:', e.message);
      list.forEach(p => this.dirty.set(p.id, p));   // se reintenta en el siguiente guardado
    }
  }

  async close() {
    await this.flush();
    await this.client?.close();
  }
}

/** Abre el almacenamiento: MongoDB si hay MONGO_URL, si no archivos en dataDir. */
export async function openStore({ mongoUrl, dataDir }) {
  const store = mongoUrl ? new MongoStore(mongoUrl, dataDir) : new FileStore(dataDir);
  await store.init();
  return store;
}
