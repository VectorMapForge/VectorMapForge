// How much the public port is used, for the dashboard's Usage page. Only sums are kept, never
// single requests: how often and how much per key and hour, why requests were refused, and
// which squares of the map were looked at. No addresses and no keys. So usage.db grows with
// the number of keys and squares, not with the number of requests, and old sums are deleted.
// See README "Usage". Tests: usage.test.js.
const fs = require('fs');
const { Database } = require('bun:sqlite');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// How long sums stay. A little over 30 days and a year, so that those ranges are complete.
const KEEP = {
  requests: { hour: 32 * DAY, day: 372 * DAY },
  places:   { day: 32 * DAY, month: 372 * DAY },
};
const PLACE_ZOOM = 10;        // squares of the map at this zoom: about 30 km wide in Korea
const MAX_ZOOM = 24;          // deeper tiles do not exist
const MAX_PLACES = 2000;      // squares kept per day and per month; the rest are one sum
const OTHER = -1;             // x and y of that sum
const MAX_PENDING = 20000;    // sums waiting in memory when the disk cannot be written

// range: how many steps it shows, and which sums they are made of.
const RANGES = {
  '24h': { steps: 24, size: HOUR,    span: 'hour', step: 'hour', places: 'day',   placeDays: 2 },
  '7d':  { steps: 7,  size: DAY,     span: 'hour', step: 'day',  places: 'day',   placeDays: 7 },
  '30d': { steps: 30, size: DAY,     span: 'hour', step: 'day',  places: 'day',   placeDays: 30 },
  '1y':  { steps: 52, size: 7 * DAY, span: 'day',  step: 'week', places: 'month', placeDays: 364 },
};

const startOf = {
  hour:  t => Math.floor(t / HOUR) * HOUR,
  day:   t => Math.floor(t / DAY) * DAY,
  month: t => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); },
};

const TILE_RE = /^\/data\/[^/]+\/(\d{1,2})\/(\d{1,8})\/(\d{1,8})\.pbf$/;
// The square a tile lies in; null for other files and for tiles larger than a square, which
// do not tell what was looked at.
function placeOf(path) {
  const m = TILE_RE.exec(path);
  if (!m) return null;
  const [z, x, y] = m.slice(1).map(Number);
  if (z < PLACE_ZOOM || z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) return null;
  const tiles = 2 ** (z - PLACE_ZOOM);
  return { x: Math.floor(x / tiles), y: Math.floor(y / tiles) };
}

class Usage {
  // `now` is replaced in tests.
  constructor(file, now = Date.now) {
    this.now = now;
    this.db = null;
    this.requests = new Map();
    this.places = new Map();
    this.cleaned = 0;
    try { this.open(file); } catch (e) {
      // The map matters more than its statistics: start again with an empty file, or without.
      const aside = `${file}.unreadable-${now()}`;
      console.error(`[usage] ${file} could not be opened (${e.message}); moved to ${aside}`);
      try { fs.renameSync(file, aside); this.open(file); } catch (e2) {
        this.db = null;
        console.error(`[usage] nothing is recorded: ${e2.message}`);
      }
    }
  }

  open(file) {
    const db = new Database(file, { create: true });
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS requests (
          span TEXT, at INTEGER, key TEXT, result TEXT, count INTEGER NOT NULL, bytes INTEGER NOT NULL,
          PRIMARY KEY (span, at, key, result)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS places (
          span TEXT, at INTEGER, x INTEGER, y INTEGER, count INTEGER NOT NULL,
          PRIMARY KEY (span, at, x, y)) WITHOUT ROWID;`);
      this.db = db;
    } catch (e) { db.close(); throw e; }
  }

  // ── Counting: in memory, written by flush() once a minute ──────────────────────────────

  add(key, result, bytes) {
    const at = startOf.hour(this.now());
    const id = `${at}|${key}|${result}`;
    const sum = this.requests.get(id);
    if (sum) { sum.count++; sum.bytes += bytes; }
    else if (this.requests.size < MAX_PENDING) this.requests.set(id, { at, key, result, count: 1, bytes });
  }

  // An answered request. `key` is the id of its access key, '' without one.
  served(key, path, status, bytes) {
    if (!this.db || status >= 400) return;
    this.add(key, 'ok', bytes);
    if (status === 204) return; // no tile there
    let place = placeOf(path);
    if (!place) return;
    const at = startOf.day(this.now());
    let id = `${at}|${place.x}|${place.y}`;
    if (!this.places.has(id) && this.places.size >= MAX_PLACES) {
      place = { x: OTHER, y: OTHER };
      id = `${at}|other`;
    }
    const sum = this.places.get(id);
    if (sum) sum.count++; else this.places.set(id, { at, ...place, count: 1 });
  }

  // A refused request. A key that is not in the list is never recorded, only that there was
  // one: made-up keys must not fill the file.
  refused(key, reason) {
    if (this.db) this.add(key, reason, 0);
  }

  // ── Storage ────────────────────────────────────────────────────────────────────────────

  // Writes what was counted since the last time, all or nothing. What could not be written
  // stays in memory for the next time.
  flush() {
    if (!this.db) return;
    if (this.requests.size || this.places.size) {
      const addRequests = this.db.query(`INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET count = count + excluded.count, bytes = bytes + excluded.bytes`);
      this.db.transaction(() => {
        for (const r of this.requests.values()) {
          for (const span of Object.keys(KEEP.requests)) addRequests.run(span, startOf[span](r.at), r.key, r.result, r.count, r.bytes);
        }
        this.writePlaces();
      })();
      this.requests.clear();
      this.places.clear();
    }
    if (this.now() - this.cleaned >= HOUR || this.now() < this.cleaned) this.clean();
  }

  writePlaces() {
    const update = this.db.query('UPDATE places SET count = count + ? WHERE span = ? AND at = ? AND x = ? AND y = ?');
    const insert = this.db.query('INSERT INTO places VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET count = count + excluded.count');
    const count = this.db.query('SELECT COUNT(*) AS n FROM places WHERE span = ? AND at = ?');
    const kept = new Map(); // squares there are, by day or month
    const busiestFirst = [...this.places.values()].sort((a, b) => b.count - a.count);
    for (const p of busiestFirst) {
      for (const span of Object.keys(KEEP.places)) {
        const at = startOf[span](p.at);
        if (update.run(p.count, span, at, p.x, p.y).changes) continue;
        const id = `${span}|${at}`;
        const n = kept.get(id) ?? count.get(span, at).n;
        const full = n >= MAX_PLACES;
        insert.run(span, at, full ? OTHER : p.x, full ? OTHER : p.y, p.count);
        kept.set(id, full ? n : n + 1);
      }
    }
  }

  // SQLite writes new sums into the room of the deleted ones, so the file stops growing.
  clean() {
    for (const [table, spans] of Object.entries(KEEP)) {
      for (const [span, time] of Object.entries(spans)) {
        this.db.query(`DELETE FROM ${table} WHERE span = ? AND at < ?`).run(span, this.now() - time);
      }
    }
    this.cleaned = this.now();
  }

  // ── Reading ────────────────────────────────────────────────────────────────────────────

  // The sums of a range. `offset` is how many minutes the reader's clock is ahead of UTC, so
  // that days begin at their midnight.
  report(range, offset = 0) {
    const r = Object.hasOwn(RANGES, range) ? RANGES[range] : null;
    if (!r) throw new RangeError(`range must be one of: ${Object.keys(RANGES).join(', ')}`);
    if (!Number.isInteger(offset) || Math.abs(offset) > 14 * 60) throw new RangeError('offset must be minutes from UTC, -840 to 840');
    if (!this.db) return null;
    this.flush();

    const shift = offset * 60 * 1000;
    const now = this.now();
    const end = r.step === 'hour' ? startOf.hour(now) + HOUR : startOf.day(now + shift) - shift + DAY;
    const start = end - r.steps * r.size;
    const keys = new Map();
    const refused = {};
    for (const row of this.db.query('SELECT at, key, result, count, bytes FROM requests WHERE span = ? AND at >= ? AND at < ?').all(r.span, start, end)) {
      let k = keys.get(row.key);
      if (!k) keys.set(row.key, k = { id: row.key, requests: 0, bytes: 0, refused: 0, series: new Array(r.steps).fill(0) });
      if (row.result === 'ok') {
        k.requests += row.count;
        k.bytes += row.bytes;
        k.series[Math.floor((row.at - start) / r.size)] += row.count;
      } else {
        k.refused += row.count;
        refused[row.result] = (refused[row.result] || 0) + row.count;
      }
    }

    const placesFrom = startOf[r.places](now - (r.placeDays - 1) * DAY);
    const squares = this.db.query('SELECT x, y, SUM(count) AS count FROM places WHERE span = ? AND at >= ? GROUP BY x, y ORDER BY count DESC').all(r.places, placesFrom);
    return {
      range, step: r.step,
      steps: Array.from({ length: r.steps }, (_, i) => start + i * r.size),
      since: this.db.query("SELECT MIN(at) AS at FROM requests WHERE span = 'day'").get().at,
      keys: [...keys.values()].sort((a, b) => b.requests - a.requests || b.refused - a.refused),
      refused,
      places: {
        zoom: PLACE_ZOOM,
        since: placesFrom,
        squares: squares.filter(s => s.x !== OTHER),
        other: squares.find(s => s.x === OTHER)?.count || 0,
      },
    };
  }

  close() {
    try { this.flush(); } finally { this.db?.close(); this.db = null; }
  }
}

module.exports = { Usage, RANGES, MAX_PLACES, placeOf };
