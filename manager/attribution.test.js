// Run with `bun test` in this folder (docs/testing.md).
const { test, expect, beforeEach, afterEach } = require('bun:test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Attribution, CREDITS, creditsOf, PRESETS_MAX } = require('./attribution');

let dir, file;
const open = () => new Attribution(file);
const status = fn => { try { fn(); } catch (e) { return e.status ?? e; } return 'ok'; };
const APP = { name: 'App', position: 'top-left', marginX: 12, marginY: 80 };

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attribution-')); file = path.join(dir, 'attribution.json'); });
afterEach(() => fs.rmSync(dir, { recursive: true }));

test('without a choice the credits are in the default place', () => {
  expect(open().forKey(null)).toEqual({ position: 'bottom-right', marginX: 0, marginY: 0, credits: CREDITS });
  expect(CREDITS.map(c => c.text).join()).toMatch(/OpenMapTiles.*OpenStreetMap/);
});

test('a key has its own preset, the others that of everyone', () => {
  const a = open();
  const app = a.create(APP), site = a.create({ ...APP, name: 'Site', position: 'bottom-center' });
  a.setEveryone(site.id);
  const again = open();
  expect(again.forKey({ attribution: app.id })).toMatchObject({ position: 'top-left', marginX: 12, marginY: 80, credits: CREDITS });
  for (const key of [null, {}, { attribution: null }, { attribution: 'gone' }]) expect(again.forKey(key).position).toBe('bottom-center');
});

test('presets are changed, and deleted only when nothing uses them', () => {
  const a = open();
  const app = a.create(APP);
  expect(a.update(app.id, { marginY: 0 })).toMatchObject({ name: 'App', marginX: 12, marginY: 0 });
  a.setEveryone(app.id);
  expect(status(() => a.remove(app.id))).toBe(409);
  a.setEveryone('default');
  expect(status(() => a.remove(app.id, ['Phone']))).toBe(409);
  a.remove(app.id);
  expect(open().presets.map(p => p.name)).toEqual(['Default']);
  expect(status(() => a.update('default', { marginX: 1 }))).toBe(400);
  expect(status(() => a.remove('default'))).toBe(400);
  expect(status(() => a.remove('nothing'))).toBe(404);
  expect(status(() => a.setEveryone('nothing'))).toBe(404);
});

test('only good values are taken', () => {
  const a = open();
  a.create(APP);
  expect(status(() => a.create({ ...APP, name: ' app ' }))).toBe(409);
  expect(status(() => a.create({ ...APP, name: 'default' }))).toBe(409);
  for (const bad of [{ name: '' }, { name: undefined }, { position: 'middle' }, { position: '<b>' }, { marginX: -1 }, { marginX: 201 }, { marginY: 1.5 }, { marginY: '5' }, { marginY: NaN }]) {
    expect(status(() => a.create({ ...APP, name: 'Other', ...bad }))).toBe(400);
  }
  for (let i = a.own.length; i < PRESETS_MAX; i++) a.create({ ...APP, name: `n${i}` });
  expect(status(() => a.create({ ...APP, name: 'one more' }))).toBe(400);
});

test('an unreadable file gives the default place and is kept', () => {
  for (const bad of ['{', 'null', '{"presets":[{"id":"x","name":"X","position":"nowhere"}]}']) {
    fs.writeFileSync(file, bad);
    expect(open().forKey(null).position).toBe('bottom-right');
  }
  expect(fs.readdirSync(dir).some(f => f.includes('unreadable'))).toBe(true);
});

test('a change that cannot be saved is not made', () => {
  const a = open();
  a.file = path.join(dir, 'missing', 'attribution.json');
  expect(status(() => a.create(APP))).not.toBe('ok');
  expect(a.presets).toHaveLength(1);
});

test('credits of other makers stay', () => {
  expect(creditsOf('<a>© OpenStreetMap contributors</a>')).toBe(creditsOf(''));
  expect(creditsOf('© Someone')).toEndWith(' © Someone');
});
