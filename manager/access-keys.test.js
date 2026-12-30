// Run with `bun test` in this folder (docs/testing.md).
const { test, expect, beforeEach, afterEach } = require('bun:test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AccessKeys, expiryOf } = require('./access-keys');

const DAY = 24 * 60 * 60 * 1000;
let dir, file, clock;
const open = () => new AccessKeys(file, () => clock);
const status = fn => { try { fn(); } catch (e) { return e.status ?? e; } return 'ok'; };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keys-'));
  file = path.join(dir, 'keys.json');
  clock = Date.parse('2027-01-31T10:00:00.000Z');
});
afterEach(() => fs.rmSync(dir, { recursive: true }));

test('ends of the lifetimes stay on the calendar', () => {
  const end = (lifetime, from) => expiryOf(lifetime, Date.parse(from));
  expect(end('day', '2026-12-31T23:59:59.000Z')).toBe('2027-01-01T23:59:59.000Z');
  expect(end('week', '2027-02-25T00:00:00.000Z')).toBe('2027-03-04T00:00:00.000Z');
  expect(end('month', '2027-01-31T10:00:00.000Z')).toBe('2027-02-28T10:00:00.000Z');
  expect(end('month', '2028-01-31T10:00:00.000Z')).toBe('2028-02-29T10:00:00.000Z');
  expect(end('month', '2026-12-31T10:00:00.000Z')).toBe('2027-01-31T10:00:00.000Z');
  expect(end('year', '2028-02-29T10:00:00.000Z')).toBe('2029-02-28T10:00:00.000Z');
  expect(end('unlimited', '2027-01-01T00:00:00.000Z')).toBeNull();
  for (const bad of [undefined, null, '', 'decade', 1e308, -1, '__proto__']) expect(status(() => expiryOf(bad, clock))).toBe(400);
});

test('a key is given out once and kept as a hash', () => {
  const made = open().create({ name: ' App ', lifetime: 'unlimited' });
  expect(made).toMatchObject({ name: 'App', status: 'active', expires: null, hint: made.key.slice(-4) });
  expect(fs.readFileSync(file, 'utf8')).not.toContain(made.key);
  const again = open();
  expect(again.usable(made.key)?.id).toBe(made.id);
  expect(again.usable('x')).toBeNull();
  expect(again.usable(again.keys[0].hash)).toBeNull();
  const listed = JSON.stringify(again.list());
  expect(listed).not.toContain(made.key);
  expect(listed).not.toContain(again.keys[0].hash);
});

test('an expired key stops at its end', () => {
  const keys = open();
  const { key } = keys.create({ name: 'a', lifetime: 'day' });
  clock += DAY - 1;
  expect(keys.usable(key)).not.toBeNull();
  clock += 1;
  expect(keys.usable(key)).toBeNull();
  expect(keys.list().keys[0].status).toBe('expired');
  keys.keys[0].expires = 'not a date';
  expect(keys.usable(key)).toBeNull();
});

test('names are required, unique and at most 100 characters', () => {
  const keys = open();
  const make = name => status(() => keys.create({ name, lifetime: 'year' }));
  expect(make('App')).toBe('ok');
  for (const same of ['App', 'app', ' APP ']) expect(make(same)).toBe(409);
  for (const bad of [undefined, null, 5, '', '  ', 'a'.repeat(101), 'a\nb', 'App\u200B']) expect(make(bad)).toBe(400);
  expect(make('가'.repeat(100))).toBe('ok');
  expect(make('🗺'.repeat(100))).toBe('ok');
  const [app, other] = keys.keys;
  expect(status(() => keys.update(other.id, { name: 'aPP' }))).toBe(409);
  expect(keys.update(app.id, { name: 'APP' }).name).toBe('APP');
  expect(keys.keys).toHaveLength(3);
});

test('disabling is apart from revoking', () => {
  const keys = open();
  const { id, key } = keys.create({ name: 'a', lifetime: 'unlimited' });
  expect(keys.update(id, { enabled: false }).status).toBe('disabled');
  expect(keys.usable(key)).toBeNull();
  keys.revoke(id);
  expect(keys.restore(id).status).toBe('disabled');
  expect(keys.update(id, { enabled: true }).status).toBe('active');
  expect(keys.usable(key)).not.toBeNull();
  expect(status(() => keys.update(id, { enabled: 'no' }))).toBe(400);
});

test('a revoked key can be restored for 30 days, then it is gone', () => {
  const keys = open();
  const { id, key } = keys.create({ name: 'a', lifetime: 'unlimited' });
  keys.revoke(id);
  expect(keys.usable(key)).toBeNull();
  expect(status(() => keys.revoke(id))).toBe(404);
  expect(status(() => keys.update(id, { enabled: true }))).toBe(404);
  clock += 30 * DAY - 1;
  expect(open().restore(id).status).toBe('active');

  const later = open();
  later.revoke(id);
  clock += 30 * DAY;
  expect(status(() => later.restore(id))).toBe(404);
  expect(open().list().keys).toHaveLength(0);
});

test('a name in the trash is free, and blocks the restore once taken', () => {
  const keys = open();
  const first = keys.create({ name: 'a', lifetime: 'unlimited' });
  keys.revoke(first.id);
  const second = keys.create({ name: 'A', lifetime: 'unlimited' });
  expect(status(() => keys.restore(first.id))).toBe(409);
  keys.update(second.id, { name: 'b' });
  expect(keys.restore(first.id).name).toBe('a');
});

test('keys of the older file go on working', () => {
  const old = (key, name) => ({ key, name, enabled: true, sites: [], created: '2026-12-05T00:00:00.000Z', lastUsed: null });
  fs.writeFileSync(file, JSON.stringify({ mode: 'keys', keys: [old('one-1111', 'Unnamed'), old('two-2222', 'Unnamed'), { ...old('off-3333', 'x'), enabled: false }] }));
  const keys = open();
  expect(keys.mode).toBe('keys');
  expect(keys.keys.map(k => k.name)).toEqual(['Unnamed', 'Unnamed (2)', 'x']);
  expect(keys.usable('one-1111')).not.toBeNull();
  expect(keys.usable('two-2222')).not.toBeNull();
  expect(keys.usable('off-3333')).toBeNull();
  expect(fs.readFileSync(file, 'utf8')).not.toContain('one-1111');
});

test('an unreadable file closes the map and is kept', () => {
  for (const text of ['{', 'null', '{"mode":"open"}']) {
    fs.writeFileSync(file, text);
    const keys = open();
    expect(keys.mode).toBe('keys');
    expect(fs.readFileSync(keys.broken, 'utf8')).toBe(text);
    clock += 1;
  }
});

test('a change that cannot be saved is undone', () => {
  const keys = open();
  const { id } = keys.create({ name: 'a', lifetime: 'unlimited' });
  keys.file = path.join(dir, 'missing', 'keys.json');
  expect(status(() => keys.revoke(id))).not.toBe('ok');
  expect(status(() => keys.create({ name: 'b', lifetime: 'day' }))).not.toBe('ok');
  expect(keys.keys).toHaveLength(1);
  expect(keys.list().keys[0].status).toBe('active');
});
