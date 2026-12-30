// Run with `bun test` in this folder (docs/testing.md).
const { test, expect, beforeEach, afterEach } = require('bun:test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Usage, MAX_PLACES, placeOf } = require('./usage');

const HOUR = 60 * 60 * 1000, DAY = 24 * HOUR;
const SEOUL = '/data/global/14/13970/6344.pbf';
let dir, file, clock, opened;
const open = () => { const u = new Usage(file, () => clock); opened.push(u); return u; };
const total = list => list.reduce((a, b) => a + b, 0);
const rows = u => u.db.query('SELECT (SELECT COUNT(*) FROM requests) + (SELECT COUNT(*) FROM places) AS n').get().n;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  file = path.join(dir, 'usage.db');
  clock = Date.parse('2027-03-10T20:30:00.000Z');
  opened = [];
});
afterEach(() => { for (const u of opened) u.db?.close(); fs.rmSync(dir, { recursive: true }); });

test('requests are summed by key and hour, and survive a restart', () => {
  const u = open();
  for (let i = 0; i < 1000; i++) u.served('app', SEOUL, 200, 50);
  u.served('', '/styles/global/style.json', 200, 10);
  u.served('', '/nothing', 404, 10);
  clock -= 3 * HOUR; u.served('app', SEOUL, 304, 0); clock += 3 * HOUR;
  u.close();
  const again = open();
  expect(rows(again)).toBeLessThan(10);
  const r = again.report('24h');
  expect(r.keys.map(k => [k.id, k.requests, k.bytes])).toEqual([['app', 1001, 50000], ['', 1, 10]]);
  expect(r.keys[0].series[23]).toBe(1000);
  expect(r.keys[0].series[20]).toBe(1);
  expect(r.places.squares).toEqual([{ x: 873, y: 396, count: 1001 }]);
  for (const range of ['7d', '30d', '1y']) expect(total(again.report(range).keys[0].series)).toBe(1001);
});

test('days begin at midnight of the reader', () => {
  const u = open(); // 20:30 UTC is 05:30 of the next day in Korea
  u.served('a', SEOUL, 200, 1);
  clock -= 6 * HOUR; u.served('a', SEOUL, 200, 1); clock += 6 * HOUR;
  expect(u.report('7d', 0).keys[0].series.slice(-2)).toEqual([0, 2]);
  const korea = u.report('7d', 540);
  expect(korea.keys[0].series.slice(-2)).toEqual([1, 1]);
  expect(new Date(korea.steps.at(-1)).toISOString()).toBe('2027-03-10T15:00:00.000Z');
});

test('refusals are kept by reason, made-up keys only as a number', () => {
  const u = open();
  for (let i = 0; i < 5000; i++) u.refused('', 'unknown');
  u.refused('', 'missing'); u.refused('app', 'expired');
  const r = u.report('24h');
  expect(r.refused).toEqual({ unknown: 5000, missing: 1, expired: 1 });
  expect(r.keys.find(k => k.id === 'app')).toMatchObject({ requests: 0, refused: 1 });
  expect(rows(u)).toBe(6);
});

test('only close tiles tell a place', () => {
  expect(placeOf('/data/korea/10/873/396.pbf')).toEqual({ x: 873, y: 396 });
  expect(placeOf('/data/korea/18/223520/101504.pbf')).toEqual({ x: 873, y: 396 });
  for (const no of ['/data/korea/9/436/198.pbf', '/data/korea/10/1024/0.pbf', '/data/korea/99/1/1.pbf', '/data/korea.json', '/fonts/a/0-255.pbf', '/data/a/10/-1/5.pbf']) expect(placeOf(no)).toBeNull();
  const u = open();
  u.served('', SEOUL, 204, 0);
  expect(u.report('24h').places.squares).toHaveLength(0);
});

test('squares over the limit become one sum', () => {
  const u = open();
  const look = i => u.served('', `/data/w/10/${i % 1000}/${Math.floor(i / 1000)}.pbf`, 200, 1);
  for (let i = 0; i < MAX_PLACES + 500; i++) look(i);
  u.flush();
  for (let i = 3000; i < 3700; i++) look(i);
  look(0);
  for (const range of ['24h', '1y']) {
    const { squares, other } = u.report(range).places;
    expect(squares.length).toBeLessThanOrEqual(MAX_PLACES);
    expect(total(squares.map(s => s.count)) + other).toBe(MAX_PLACES + 1201);
    expect(squares.find(s => s.x === 0 && s.y === 0).count).toBe(2);
  }
});

test('old sums go, and the file stops growing', () => {
  const u = open();
  u.db.exec('PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY'); // a thousand days in a moment
  const sizes = [];
  for (let day = 0; day < 1000; day++) {
    for (let k = 0; k < 3; k++) for (let i = 0; i < 20; i++) u.served(`key${k}`, `/data/w/10/${(day * 7 + i) % 1000}/5.pbf`, 200, 100);
    u.flush();
    if (day === 450 || day === 999) sizes.push([rows(u), fs.statSync(file).size]);
    clock += DAY;
  }
  expect(sizes[1][0]).toBeLessThanOrEqual(sizes[0][0] * 1.05);
  expect(sizes[1][1]).toBeLessThanOrEqual(sizes[0][1] * 1.1);
  clock += 400 * DAY; u.cleaned = 0; u.flush();
  expect(rows(u)).toBe(0);
});

test('what cannot be written is kept for the next time', () => {
  const u = open();
  u.served('a', SEOUL, 200, 1);
  u.db.exec('PRAGMA query_only = 1');
  expect(() => u.flush()).toThrow();
  u.served('a', SEOUL, 200, 1);
  u.db.exec('PRAGMA query_only = 0');
  expect(u.report('24h').keys[0].requests).toBe(2);
});

test('a damaged file does not stop the map', () => {
  fs.writeFileSync(file, 'not a database, '.repeat(100));
  const u = open();
  u.served('a', SEOUL, 200, 1);
  expect(u.report('24h').keys[0].requests).toBe(1);
  expect(fs.readdirSync(dir).some(f => f.includes('unreadable'))).toBe(true);
  const none = new Usage(path.join(dir, 'missing', 'usage.db'), () => clock);
  none.served('a', SEOUL, 200, 1); none.refused('', 'missing'); none.flush();
  expect(none.report('24h')).toBeNull();
  none.close();
});

test('other ranges and offsets are refused', () => {
  const u = open();
  for (const bad of ['2h', '', undefined, 'constructor']) expect(() => u.report(bad)).toThrow(RangeError);
  for (const bad of [NaN, 0.5, 9999]) expect(() => u.report('24h', bad)).toThrow(RangeError);
  expect(u.report('24h')).toMatchObject({ keys: [], refused: {}, since: null });
});
