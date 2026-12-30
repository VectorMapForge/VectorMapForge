// The access keys of the public port: their rules, and keys.json where they are kept.
// See README "Access Keys". Tests: access-keys.test.js.
const crypto = require('crypto');
const fs = require('fs');

const NAME_MAX = 100;
const TRASH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const LIFETIMES = ['day', 'week', 'month', 'year', 'unlimited'];
const SITE_RE = /^([a-z][a-z0-9+.-]*:\/\/)?(\*\.)?[a-z0-9.-]+(:\d+)?$/i;
// Control and invisible characters, with which two names could look the same.
const HIDDEN_RE = /[\p{Cc}\u200B\u200E\u200F\u2028-\u202E\u2060\uFEFF]/u;

// A refusal to show to the admin, with its HTTP status.
class KeyError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// The same day `months` later, or the last day of that month when it is shorter: Jan 31 plus a
// month is Feb 28, where Date alone runs over into March.
function addMonths(from, months) {
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

// When a key made at `from` (milliseconds) ends; null for never. Only the listed lifetimes
// exist, so no number from outside can run out of range.
function expiryOf(lifetime, from) {
  switch (lifetime) {
    case 'day':       return new Date(from + DAY_MS).toISOString();
    case 'week':      return new Date(from + 7 * DAY_MS).toISOString();
    case 'month':     return addMonths(from, 1).toISOString();
    case 'year':      return addMonths(from, 12).toISOString();
    case 'unlimited': return null;
    default: throw new KeyError(`lifetime must be one of: ${LIFETIMES.join(', ')}`);
  }
}

function cleanName(value) {
  if (typeof value !== 'string') throw new KeyError('A name is required');
  const name = value.normalize('NFC').trim();
  if (!name) throw new KeyError('A name is required');
  if ([...name].length > NAME_MAX) throw new KeyError(`A name has at most ${NAME_MAX} characters`);
  if (HIDDEN_RE.test(name)) throw new KeyError('The name has invisible characters');
  return name;
}

function cleanSites(list) {
  if (!Array.isArray(list)) throw new KeyError('sites must be a list');
  const sites = [...new Set(list.map(v => String(v).trim().replace(/\/+$/, '')).filter(Boolean))];
  const bad = sites.find(v => !SITE_RE.test(v));
  if (bad) throw new KeyError(`Not a valid site: ${bad}`);
  return sites;
}

// The id of an attribution preset (attribution.js), or null for that of everyone.
function cleanPreset(value) {
  if (value !== null && (typeof value !== 'string' || value.length > 100)) throw new KeyError('attribution must be the id of a preset, or null');
  return value;
}

const hashOf = key => crypto.createHash('sha256').update(key).digest('hex');
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

class AccessKeys {
  // `now` is replaced in tests.
  constructor(file, now = Date.now) {
    this.file = file;
    this.now = now;
    this.mode = 'open';
    this.keys = [];
    this.broken = null;
    this.unsaved = false;
    this.load();
  }

  load() {
    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!saved || !Array.isArray(saved.keys)) throw new Error('it has no list of keys');
    } catch (e) {
      if (e.code === 'ENOENT') return;
      // Unreadable: refuse everyone rather than open the map, and keep the file aside so a
      // change in the dashboard does not overwrite it.
      this.broken = `${this.file}.unreadable-${this.now()}`;
      try { fs.renameSync(this.file, this.broken); } catch {}
      console.error(`[access] ${this.file} could not be read (${e.message}); moved to ${this.broken}. The public port refuses every request until keys are set again.`);
      this.mode = 'keys';
      return;
    }
    this.mode = saved.mode === 'keys' ? 'keys' : 'open';
    this.keys = saved.keys;
    // A full disk must not keep the map from starting; tick() tries again.
    try {
      if (this.keys.some(k => k.key)) this.upgrade();
      this.emptyTrash();
    } catch (e) {
      this.unsaved = true;
      console.error(`[access] ${this.file} could not be written: ${e.message}`);
    }
  }

  // Files before 2026-12-30 held the keys themselves, and names could repeat. The keys go on
  // working; only their hash is kept.
  upgrade() {
    const old = this.keys;
    this.keys = [];
    for (const { key, ...entry } of old) {
      if (key) Object.assign(entry, { id: crypto.randomUUID(), hash: hashOf(key), hint: key.slice(-4), expires: null, revoked: null });
      const base = entry.name || 'Unnamed';
      for (let n = 2; this.named(entry.name = entry.name || base); n++) entry.name = `${base} (${n})`;
      this.keys.push(entry);
    }
    this.save();
    console.log(`[access] ${this.file}: ${old.length} keys are now kept as hashes`);
  }

  save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ mode: this.mode, keys: this.keys }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.unsaved = false;
  }

  // Runs `change`, saves, and undoes the change when it could not be saved, so that memory
  // and file never differ.
  commit(change) {
    const before = { mode: this.mode, keys: structuredClone(this.keys) };
    try {
      const result = change();
      this.save();
      return result;
    } catch (e) {
      Object.assign(this, before);
      throw e;
    }
  }

  // Called every minute: the last uses, and what has been in the trash long enough.
  // (A timer per key would not do: setTimeout cannot wait 30 days, it overflows at 24.8.)
  tick() {
    this.emptyTrash();
    if (this.unsaved) this.save();
  }

  emptyTrash() {
    const left = this.keys.filter(k => !(k.revoked && Date.parse(k.revoked) + TRASH_DAYS * DAY_MS <= this.now()));
    if (left.length === this.keys.length) return;
    this.commit(() => { this.keys = left; });
  }

  // revoked, expired, disabled or active. An end that cannot be read counts as past.
  statusOf(k) {
    if (k.revoked) return 'revoked';
    if (k.expires && !(Date.parse(k.expires) > this.now())) return 'expired';
    return k.enabled ? 'active' : 'disabled';
  }

  // The entry of a key someone sent, whatever its status.
  find(key) {
    const hash = hashOf(key);
    return this.keys.find(k => k.hash === hash) || null;
  }

  // The same, if the key may be used now.
  usable(key) {
    const entry = this.find(key);
    return entry && this.statusOf(entry) === 'active' ? entry : null;
  }

  // Kept in memory and written by tick(), at most once a minute.
  touch(entry) {
    const now = new Date(this.now()).toISOString();
    if (entry.lastUsed?.slice(0, 16) === now.slice(0, 16)) return;
    entry.lastUsed = now;
    this.unsaved = true;
  }

  // What the dashboard sees: no key and no hash.
  view(k) {
    const { hash, ...shown } = k;
    return {
      ...shown,
      status: this.statusOf(k),
      deleted: k.revoked ? new Date(Date.parse(k.revoked) + TRASH_DAYS * DAY_MS).toISOString() : null,
    };
  }

  list() {
    return { mode: this.mode, broken: this.broken, keys: this.keys.map(k => this.view(k)) };
  }

  setMode(mode) {
    if (!['open', 'keys'].includes(mode)) throw new KeyError('mode must be "open" or "keys"');
    this.commit(() => { this.mode = mode; });
  }

  // The key with this name, other than `except`. Names in the trash are free to use.
  named(name, except) {
    return this.keys.find(k => k !== except && !k.revoked && sameName(k.name, name));
  }
  requireFree(name, except) {
    if (this.named(name, except)) throw new KeyError(`There is already a key named "${name}"`, 409);
  }

  get(id, revoked = false) {
    const entry = this.keys.find(k => k.id === id && !!k.revoked === revoked);
    if (!entry) throw new KeyError(revoked ? 'No such key in the trash' : 'No such key', 404);
    return entry;
  }

  // The answer is the only time the key itself is given out.
  create({ name, lifetime, sites = [], attribution = null } = {}) {
    const key = crypto.randomUUID();
    const now = this.now();
    const entry = {
      id: crypto.randomUUID(),
      hash: hashOf(key),
      hint: key.slice(-4),
      name: cleanName(name),
      enabled: true,
      sites: cleanSites(sites),
      created: new Date(now).toISOString(),
      expires: expiryOf(lifetime, now),
      lastUsed: null,
      attribution: cleanPreset(attribution),
      revoked: null,
    };
    this.requireFree(entry.name);
    this.commit(() => { this.keys.push(entry); });
    return { ...this.view(entry), key };
  }

  update(id, { name, enabled, sites, attribution } = {}) {
    const entry = this.get(id);
    const change = {};
    if (name !== undefined) {
      change.name = cleanName(name);
      this.requireFree(change.name, entry);
    }
    if (enabled !== undefined) {
      if (typeof enabled !== 'boolean') throw new KeyError('enabled must be true or false');
      change.enabled = enabled;
    }
    if (sites !== undefined) change.sites = cleanSites(sites);
    if (attribution !== undefined) change.attribution = cleanPreset(attribution);
    this.commit(() => { Object.assign(entry, change); });
    return this.view(entry);
  }

  revoke(id) {
    const entry = this.get(id);
    this.commit(() => { entry.revoked = new Date(this.now()).toISOString(); });
    return this.view(entry);
  }

  // Back as it was: disabled if it was disabled, and with its old end.
  restore(id) {
    this.emptyTrash();
    const entry = this.get(id, true);
    if (this.named(entry.name)) throw new KeyError(`Another key is now named "${entry.name}": rename that one first`, 409);
    this.commit(() => { entry.revoked = null; });
    return this.view(entry);
  }
}

module.exports = { AccessKeys, KeyError, cleanName, sameName, expiryOf, NAME_MAX, TRASH_DAYS, LIFETIMES };
