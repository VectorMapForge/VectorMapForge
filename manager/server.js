const express = require('express');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const AdmZip = require('adm-zip');
const multer = require('multer');
const { Database } = require('bun:sqlite');
const { gunzipSync, gzipSync } = require('zlib');
const { createProxyMiddleware } = require('http-proxy-middleware');
const { AccessKeys, KeyError } = require('./access-keys');
const { Usage } = require('./usage');
const { Attribution, CREDITS, CREDITS_HTML, creditsOf } = require('./attribution');

const PUBLIC_PORT    = parseInt(process.env.PUBLIC_PORT || '3000');
const ADMIN_PORT     = parseInt(process.env.ADMIN_PORT  || '3001');
const BUILD_DISABLED = process.env.BUILD_DISABLED === 'true';
const PUBLIC_URL     = process.env.PUBLIC_URL || null;

const DATA_DIR        = process.env.DATA_DIR || '/osm_data';
const TEMP_DIR        = process.env.TEMP_DIR || '/osm_temp';
const DB_PATH         = path.join(DATA_DIR, 'db.json');
const TILESERVER_ROOT = path.join(DATA_DIR, 'tileserver');
// Release tags of the style and fonts fetched on first start (see docs/dependencies.md).
const OSM_BRIGHT_VERSION = 'v1.11';
const FONTS_VERSION = 'v2.0';
// Each is fetched from the VectorMapForge organization's mirror first, then from upstream.
const SOURCE_OWNERS = ['VectorMapForge', 'openmaptiles'];
// SHA-256 of what a pinned version must contain. A source whose file differs (a moved or
// replaced tag) is skipped. A version not listed here is installed unchecked, with a warning.
const STYLE_JSON_SHA256 = { 'v1.11': 'b8c4d676640b105e089f2606f2bbc5558932c5efcb9527401d8b31a43cfbddc7' };
const FONTS_ZIP_SHA256  = { 'v2.0': 'd117316544b43a5dde7ee761b36e17701e9f85574e181d76a74814240fdbaf34' };

const upload = multer({ dest: '/tmp/uploads/' });

// ── Database ──────────────────────────────────────────────────────────────────
let db = { regions: {} };
if (fs.existsSync(DB_PATH)) {
  try { db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); } catch (e) {}
}
function saveDb() { fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2)); }

// ── Fetch helper ──────────────────────────────────────────────────────────────
function fetchText(url) {
  return new Promise((resolve, reject) => {
    const get = url.startsWith('https') ? https.get : http.get;
    get(url, r => {
      if (r.statusCode >= 300 && r.statusCode < 400) return resolve(fetchText(r.headers.location));
      if (r.statusCode >= 400) { r.resume(); return reject(new Error(`HTTP ${r.statusCode}: ${url}`)); }
      let d = ''; r.on('data', c => d += c); r.on('end', () => resolve(d.trim()));
    }).on('error', reject);
  });
}

// ── Sources ───────────────────────────────────────────────────────────────────
// Each source: { id, name, desc, cacheFile, fetch(), getMd5(region) }
const regionsBySource = {};

async function fetchGeofabrikIndex() {
  const html = await fetchText('https://download.geofabrik.de/index-v1.json');
  const geojson = JSON.parse(html);
  return geojson.features
    .filter(f => f.properties?.urls?.pbf)
    .map(f => {
      const coords = [];
      function collect(arr) {
        if (!Array.isArray(arr)) return;
        if (typeof arr[0] === 'number') { coords.push(arr); return; }
        arr.forEach(collect);
      }
      collect(f.geometry?.coordinates);
      let center = [0, 0];
      if (coords.length) {
        const lons = coords.map(c => c[0]), lats = coords.map(c => c[1]);
        center = [
          +((Math.min(...lons) + Math.max(...lons)) / 2).toFixed(4),
          +((Math.min(...lats) + Math.max(...lats)) / 2).toFixed(4),
        ];
      }
      return {
        id:     f.properties.id.replace(/\//g, '--'),
        name:   f.properties.name,
        url:    f.properties.urls.pbf,
        parent: f.properties.parent || null,
        center,
      };
    });
}

async function fetchBBBikeIndex() {
  const html = await fetchText('https://download.bbbike.org/osm/bbbike/');
  const skip = new Set(['Metadata', 'Screenshots', 'CHECKSUM']);
  const regions = [];
  const regex = /href="([A-Z][^"\/]{1,60})\/"/g;
  let m;
  while ((m = regex.exec(html)) !== null) {
    const hrefName = m[1];
    const name = decodeURIComponent(hrefName);
    if (skip.has(name)) continue;
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
    regions.push({
      id,
      name,
      url: `https://download.bbbike.org/osm/bbbike/${hrefName}/${hrefName}.osm.pbf`,
      parent: null,
      center: null,
    });
  }
  return regions;
}

// OpenStreetMap France publishes no index, only directory listings: walk them. Each
// `<name>.osm.pbf.md5` in a directory is one region (its PBF is `<name>-latest.osm.pbf`).
// Skipped: merge/ (combined files) and seas/ (sea areas).
const OSMFR_BASE = 'https://download.openstreetmap.fr/extracts';
async function fetchOsmFrIndex() {
  const regions = [];
  const queue = [''];
  const seen = new Set();
  const listDir = async dir => {
    const html = await fetchText(`${OSMFR_BASE}/${dir}`);
    for (const [, href] of html.matchAll(/href="([^"?#]+)"/g)) {
      if (href.startsWith('/') || href.startsWith('..') || href.includes('://')) continue;
      if (href.endsWith('/')) {
        const sub = dir + href;
        if (/^(merge|seas)\//.test(sub) || href === 'seas/' || seen.has(sub)) continue;
        seen.add(sub); queue.push(sub);
      } else if (href.endsWith('.osm.pbf.md5')) {
        const name = href.slice(0, -'.osm.pbf.md5'.length);
        const pathId = (dir + name).replace(/\//g, '--');
        regions.push({
          id: pathId,
          name: name.split(/[_-]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
            + (dir ? ` (${dir.replace(/\/$/, '').split('/').join(' / ')})` : ''),
          url: `${OSMFR_BASE}/${dir}${name}-latest.osm.pbf`,
          parent: dir ? dir.replace(/\/$/, '').replace(/\//g, '--') : null,
          center: null,
        });
      }
    }
  };
  // A few directories at a time, to be gentle with the server.
  while (queue.length) {
    const batch = queue.splice(0, 6);
    await Promise.all(batch.map(d => listDir(d).catch(e => console.warn(`osmfr: ${d}: ${e.message}`))));
  }
  return regions.sort((a, b) => a.id.localeCompare(b.id));
}

const SOURCES = [
  {
    id: 'geofabrik',
    name: 'Geofabrik',
    desc: 'Country & regional extracts (~512 regions)',
    canonicalBase: 'https://download.geofabrik.de',
    mirrors: [
      { id: 'official',  name: 'Official (download.geofabrik.de)' },
      { id: 'custom',    name: 'Custom URL...' },
    ],
    cacheFile: () => path.join(DATA_DIR, 'geofabrik-index.json'),
    fetch: fetchGeofabrikIndex,
    mirrorUrl(region, mirrorBase) {
      return region.url.replace(this.canonicalBase, mirrorBase || this.canonicalBase);
    },
    async getMd5(canonicalUrl) {
      const text = await fetchText(canonicalUrl + '.md5');
      return text.split(/\s+/)[0];
    },
  },
  {
    id: 'bbbike',
    name: 'BBBike',
    desc: 'City-level extracts (~200 cities)',
    canonicalBase: 'https://download.bbbike.org/osm/bbbike',
    mirrors: [
      { id: 'official', name: 'Official (download.bbbike.org)' },
      { id: 'gwdg',     name: 'GWDG Mirror (Germany)',         base: 'https://ftp5.gwdg.de/pub/misc/openstreetmap/download.bbbike.org/osm/bbbike' },
      { id: 'utwente',  name: 'Univ. of Twente (Netherlands)', base: 'https://ftp.snt.utwente.nl/pub/misc/openstreetmap/download.bbbike.org/osm/bbbike' },
      { id: 'custom',   name: 'Custom URL...' },
    ],
    cacheFile: () => path.join(DATA_DIR, 'bbbike-index.json'),
    fetch: fetchBBBikeIndex,
    mirrorUrl(region, mirrorBase) {
      return region.url.replace(this.canonicalBase, mirrorBase || this.canonicalBase);
    },
    async getMd5(canonicalUrl) {
      const dir = canonicalUrl.substring(0, canonicalUrl.lastIndexOf('/'));
      const text = await fetchText(`${dir}/CHECKSUM.txt`);
      const line = text.split('\n').find(l => /\.osm\.pbf\s*$/.test(l.trim()));
      return line ? line.trim().split(/\s+/)[0] : null;
    },
  },
  {
    id: 'osmfr',
    name: 'OpenStreetMap France',
    desc: 'Country & regional extracts, detailed for France and some countries',
    canonicalBase: OSMFR_BASE,
    mirrors: [
      { id: 'official', name: 'Official (download.openstreetmap.fr)' },
      { id: 'custom',   name: 'Custom URL...' },
    ],
    cacheFile: () => path.join(DATA_DIR, 'osmfr-index.json'),
    fetch: fetchOsmFrIndex,
    mirrorUrl(region, mirrorBase) {
      return region.url.replace(this.canonicalBase, mirrorBase || this.canonicalBase);
    },
    // Its extracts cut ways at the boundary, leaving references to nodes outside the file;
    // Tilemaker stops on those unless told to skip them.
    tilemakerArgs: ['--skip-integrity'],
    // Its PBFs have no bounding box in the header, and Tilemaker cannot read its shapefile
    // layers without one: take it from the region's boundary in polygons/ (same path, .poly).
    async bbox(region) {
      const polyUrl = region.url.replace(`${OSMFR_BASE}/`, 'https://download.openstreetmap.fr/polygons/')
        .replace(/-latest\.osm\.pbf$/, '.poly');
      const pts = [...(await fetchText(polyUrl)).matchAll(/^\s+(-?[\d.Ee+-]+)\s+(-?[\d.Ee+-]+)\s*$/gm)]
        .map(m => [Number(m[1]), Number(m[2])]);
      if (!pts.length) throw new Error(`no coordinates in ${polyUrl}`);
      return [Math.min(...pts.map(q => q[0])), Math.min(...pts.map(q => q[1])),
              Math.max(...pts.map(q => q[0])), Math.max(...pts.map(q => q[1]))];
    },
    async getMd5(canonicalUrl) {
      // monaco-latest.osm.pbf -> monaco.osm.pbf.md5 ("<md5>  monaco.osm.pbf")
      const text = await fetchText(canonicalUrl.replace(/-latest\.osm\.pbf$/, '.osm.pbf.md5'));
      return text.split(/\s+/)[0];
    },
  },
];

function getSource(id) { return SOURCES.find(s => s.id === id); }
function getRegionById(id, sourceId) {
  const list = regionsBySource[sourceId] || [];
  // Try exact match first, then try slash↔dash conversions for backward compatibility
  return list.find(r => r.id === id)
      || list.find(r => r.id === id.replace(/\//g, '--'))
      || list.find(r => r.id === id.replace(/--/g, '/'))
      || null;
}

async function loadSourceIndex(source) {
  const cacheFile = source.cacheFile();
  if (fs.existsSync(cacheFile)) {
    try {
      regionsBySource[source.id] = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      console.log(`Loaded ${regionsBySource[source.id].length} ${source.id} regions from cache`);
      return;
    } catch (e) {}
  }
  regionsBySource[source.id] = await source.fetch();
  fs.writeFileSync(cacheFile, JSON.stringify(regionsBySource[source.id], null, 2));
  console.log(`Fetched ${regionsBySource[source.id].length} ${source.id} regions`);
}

// ── MBTiles cache ─────────────────────────────────────────────────────────────
const mbtilesCache = new Map();

function getMbtilesDb(regionId) {
  if (mbtilesCache.has(regionId)) return mbtilesCache.get(regionId);
  const p = path.join(DATA_DIR, 'mbtiles', `${regionId}.mbtiles`);
  if (!fs.existsSync(p)) return null;
  const mdb = new Database(p, { readonly: true });
  mbtilesCache.set(regionId, mdb);
  return mdb;
}

function closeMbtilesDb(regionId) {
  if (!mbtilesCache.has(regionId)) return;
  try { mbtilesCache.get(regionId).close(); } catch (e) {}
  mbtilesCache.delete(regionId);
}

const regionBoundsIndex = new Map();
let regionBoundsLoaded = false;

function loadRegionBoundsIndex() {
  if (regionBoundsLoaded) return;
  regionBoundsIndex.clear();
  const mbtilesDir = path.join(DATA_DIR, 'mbtiles');
  if (!fs.existsSync(mbtilesDir)) return;
  
  for (const file of fs.readdirSync(mbtilesDir)) {
    if (!file.endsWith('.mbtiles') || file === 'global.mbtiles') continue;
    const id = file.replace('.mbtiles', '');
    const db = getMbtilesDb(id);
    if (!db) continue;
    
    try {
      const meta = {};
      db.query('SELECT name, value FROM metadata').all()
        .forEach(r => { meta[r.name] = r.value; });
      
      regionBoundsIndex.set(id, {
        bounds: meta.bounds ? meta.bounds.split(',').map(Number) : [-180, -85, 180, 85],
        minzoom: parseInt(meta.minzoom) || 0,
        maxzoom: parseInt(meta.maxzoom) || 14,
      });
    } catch (e) {
      console.warn(`Failed to load bounds for ${id}:`, e.message);
    }
  }
  regionBoundsLoaded = true;
  console.log(`Loaded bounds for ${regionBoundsIndex.size} regions`);
}

// Where a region really has data: the extent of its tiles at the deepest zoom. A region's
// recorded bounds come from its extract's boundary, which can take in a lot of sea (Monaco's
// territorial waters put the middle of its box in the sea). Used for TileJSON bounds and
// center, so a viewer fits the land. Cached until the file changes.
// With `withSea`, tiles that hold only sea count too: that is the area the region's own sea
// covers (basemap-coverage). Without it they are left out: a sea-only tile is one small polygon
// (about 75 bytes gzipped), while a tile with any land feature is larger.
const SEA_ONLY_TILE_BYTES = 128;
const dataBoundsCache = new Map();
function dataBounds(id, { withSea = false } = {}) {
  const file = path.join(DATA_DIR, 'mbtiles', `${id}.mbtiles`);
  let key;
  try { key = `${id}:${withSea}:${fs.statSync(file).mtimeMs}`; } catch { return null; }
  if (dataBoundsCache.has(key)) return dataBoundsCache.get(key);
  let bounds = null;
  try {
    const mdb = getMbtilesDb(id);
    const z = mdb?.query('SELECT MAX(zoom_level) AS z FROM tiles').get()?.z;
    if (z != null) {
      const extent = minBytes => mdb.query(`SELECT MIN(tile_column) AS x0, MAX(tile_column) AS x1,
        MIN(tile_row) AS r0, MAX(tile_row) AS r1 FROM tiles
        WHERE zoom_level = ? AND length(tile_data) > ?`).get(z, minBytes);
      // A region that is all sea (or all tiny tiles) falls back to every tile.
      let r = withSea ? extent(0) : extent(SEA_ONLY_TILE_BYTES);
      if (r?.x0 == null) r = extent(0);
      const n = 2 ** z;
      // MBTiles rows count from the bottom (TMS); XYZ rows from the top.
      bounds = [
        (r.x0 / n) * 360 - 180, tileYToLat(n - r.r0, n),
        ((r.x1 + 1) / n) * 360 - 180, tileYToLat(n - 1 - r.r1, n),
      ].map(v => +v.toFixed(6));
    }
  } catch (e) {
    console.warn(`Failed to read the data extent of ${id}:`, e.message);
  }
  for (const k of dataBoundsCache.keys()) if (k.startsWith(`${id}:${withSea}:`)) dataBoundsCache.delete(k);
  dataBoundsCache.set(key, bounds);
  return bounds;
}

// The union of every region's data extent, for the merged global source.
function globalDataBounds() {
  const mbtilesDir = path.join(DATA_DIR, 'mbtiles');
  const all = (fs.existsSync(mbtilesDir) ? fs.readdirSync(mbtilesDir) : [])
    // Not a build's unfinished file (<id>_temp.mbtiles), which Tilemaker holds locked.
    .filter(f => f.endsWith('.mbtiles') && f !== 'global.mbtiles' && !f.endsWith('_temp.mbtiles'))
    .map(f => dataBounds(f.replace('.mbtiles', '')))
    .filter(Boolean);
  if (!all.length) return null;
  return [
    Math.min(...all.map(b => b[0])), Math.min(...all.map(b => b[1])),
    Math.max(...all.map(b => b[2])), Math.max(...all.map(b => b[3])),
  ];
}

// TileJSON bounds and center from a data extent, else the given fallbacks. The center's zoom
// roughly fits the extent; viewer.html fits the bounds exactly.
function extentFields(bounds, fallbackBounds, fallbackCenter) {
  if (!bounds) return { bounds: fallbackBounds, center: fallbackCenter };
  const [w, s, e, n] = bounds;
  const span = Math.max(e - w, (n - s) * 1.5, 1e-6);
  const zoom = Math.max(0, Math.min(14, Math.floor(Math.log2(360 / span))));
  return { bounds, center: [+((w + e) / 2).toFixed(6), +((s + n) / 2).toFixed(6), zoom] };
}

function invalidateRegionBoundsIndex() {
  regionBoundsLoaded = false;
  regionBoundsIndex.clear();
}

function getTileBounds(z, x, y) {
  const n = Math.pow(2, z);
  const lonLeft = (x / n) * 360 - 180;
  const lonRight = ((x + 1) / n) * 360 - 180;
  const latTop = tileYToLat(y, n);
  const latBottom = tileYToLat(y + 1, n);
  return [lonLeft, latBottom, lonRight, latTop];
}

function tileYToLat(y, n) {
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n)));
  return latRad * 180 / Math.PI;
}

function tileIntersectsRegion(z, x, y, regionInfo) {
  const { bounds, minzoom, maxzoom } = regionInfo;
  if (z < minzoom || z > maxzoom) return false;
  
  const [minLon, minLat, maxLon, maxLat] = bounds;
  const [tMinLon, tMinLat, tMaxLon, tMaxLat] = getTileBounds(z, x, y);
  
  return tMinLon < maxLon && tMaxLon > minLon &&
         tMinLat < maxLat && tMaxLat > minLat;
}

function getRelevantRegionsForTile(z, x, y) {
  loadRegionBoundsIndex();
  const relevant = [];
  for (const [id, info] of regionBoundsIndex) {
    if (tileIntersectsRegion(z, x, y, info)) {
      relevant.push(id);
    }
  }
  return relevant;
}

function buildGlobalMbtiles() {
  const mbtilesDir = path.join(DATA_DIR, 'mbtiles');
  const globalPath = path.join(mbtilesDir, 'global.mbtiles');
  const tmpPath = globalPath + '.tmp';
  
  if (!fs.existsSync(mbtilesDir)) return false;
  
  const regionFiles = fs.readdirSync(mbtilesDir)
    .filter(f => f.endsWith('.mbtiles') && f !== 'global.mbtiles');
  
  if (regionFiles.length === 0) return false;
  
  console.log(`Building global.mbtiles from ${regionFiles.length} regions...`);
  
  try {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    if (fs.existsSync(globalPath)) fs.unlinkSync(globalPath);
    
    const globalDb = new Database(tmpPath);
    
    globalDb.run(`
      CREATE TABLE tiles (
        zoom_level INTEGER,
        tile_column INTEGER,
        tile_row INTEGER,
        tile_data BLOB
      );
      CREATE UNIQUE INDEX idx_tiles ON tiles(zoom_level, tile_column, tile_row);
      CREATE TABLE metadata (name TEXT, value TEXT);
    `);
    
    const metaStmt = globalDb.prepare('INSERT INTO metadata (name, value) VALUES (?, ?)');
    metaStmt.run('name', 'Global (all regions merged)');
    metaStmt.run('format', 'pbf');
    metaStmt.run('minzoom', '0');
    metaStmt.run('maxzoom', '14');
    metaStmt.run('bounds', '-180,-85,180,85');
    metaStmt.run('center', '0,0,2');
    metaStmt.run('attribution', CREDITS_HTML);
    metaStmt.finalize();
    
    for (const file of regionFiles) {
      const id = file.replace('.mbtiles', '');
      const regionPath = path.join(mbtilesDir, file);
      
      try {
        globalDb.run(`ATTACH DATABASE '${regionPath}' AS source`);
        globalDb.run(`
          INSERT OR REPLACE INTO tiles (zoom_level, tile_column, tile_row, tile_data)
          SELECT zoom_level, tile_column, tile_row, tile_data FROM source.tiles
        `);
        globalDb.run(`DETACH DATABASE source`);
        console.log(`  Merged: ${id}`);
      } catch (e) {
        console.warn(`  Failed to merge ${id}:`, e.message);
      }
    }
    
    globalDb.close();
    fs.renameSync(tmpPath, globalPath);
    
    const verifyDb = new Database(globalPath, { readonly: true });
    const count = verifyDb.query('SELECT COUNT(*) as c FROM tiles').get().c;
    verifyDb.close();
    
    console.log(`Built global.mbtiles with ${count} tiles`);
    return true;
  } catch (e) {
    console.error('Failed to build global.mbtiles:', e.message);
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    return false;
  }
}

function getGlobalMbtilesDb() {
  const globalPath = path.join(DATA_DIR, 'mbtiles', 'global.mbtiles');
  if (!fs.existsSync(globalPath)) return null;
  return getMbtilesDb('global');
}

// ── Style generation ──────────────────────────────────────────────────────────
function generateRegionStyle(regionId) {
  const baseStylePath = path.join(TILESERVER_ROOT, 'styles/osm-bright/style.json');
  if (!fs.existsSync(baseStylePath)) return;
  try {
    const style = JSON.parse(fs.readFileSync(baseStylePath, 'utf8'));
    if (style.sources?.openmaptiles) {
      style.sources[regionId] = { ...style.sources.openmaptiles, url: `mbtiles://${regionId}` };
      delete style.sources.openmaptiles;
    }
    if (style.layers) {
      style.layers = style.layers.map(l =>
        l.source === 'openmaptiles' ? { ...l, source: regionId } : l
      );
    }
    const dir = path.join(TILESERVER_ROOT, `styles/${regionId}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'style.json'), JSON.stringify(style, null, 2));
  } catch (e) { console.error(`Style generation failed for ${regionId}:`, e.message); }
}

// ── Bootstrap & provisioning ──────────────────────────────────────────────────
function bootstrap() {
  [
    path.join(DATA_DIR, 'pbf'),
    path.join(DATA_DIR, 'mbtiles'),
    path.join(DATA_DIR, 'sources'),
    TILESERVER_ROOT,
    path.join(TILESERVER_ROOT, 'styles'),
    path.join(TILESERVER_ROOT, 'fonts'),
    path.join(TEMP_DIR, 'work'),
  ].forEach(d => fs.mkdirSync(d, { recursive: true }));
}

function sh(cmd) {
  return new Promise((resolve, reject) =>
    spawn('sh', ['-c', cmd], { stdio: 'inherit' })
      .on('close', code => code === 0 ? resolve() : reject(new Error(`sh failed (${code}): ${cmd}`)))
  );
}

// Why a file does not match its pinned checksum, or null when it does (or nothing is pinned).
function checksumProblem(what, file, expected) {
  if (!fs.existsSync(file)) return `${path.basename(file)} is missing`;
  if (!expected) {
    console.warn(`[sources] ${what}: no checksum pinned for this version, installed unchecked`);
    return null;
  }
  const actual = require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return actual === expected ? null : `checksum ${actual.slice(0, 12)}… is not the pinned ${expected.slice(0, 12)}…`;
}

// Downloads from each URL in turn and keeps the first file that `check` accepts (it returns a
// problem, or null). Logs where the file came from (docs/dependencies.md).
async function fetchFirst(what, urls, dest, check) {
  for (const url of urls) {
    try {
      await sh(`curl -fsSL --connect-timeout 15 --retry 2 "${url}" -o "${dest}"`);
    } catch {
      console.warn(`[sources] ${what}: not available from ${url}, trying the next source`);
      continue;
    }
    const problem = await check(dest);
    if (!problem) {
      console.log(`[sources] ${what}: fetched from ${url}`);
      return;
    }
    console.warn(`[sources] ${what}: ${problem} at ${url}, trying the next source`);
  }
  throw new Error(`${what}: no source had it (${urls.join(', ')})`);
}

// Logs which images this start uses: tileserver-rs as compose resolved it, and the source
// recorded in the Tilemaker image when it was built.
function logImageSources() {
  console.log(`[sources] tileserver-rs image: ${process.env.TILESERVER_IMAGE || 'not passed in (TILESERVER_IMAGE)'}`);
  if (process.env.BUILD_DISABLED === 'true') return;
  const image = process.env.TILEMAKER_IMAGE || 'tilemaker:local-v3.2.0';
  let out = '';
  const proc = spawn('docker', ['image', 'inspect', '--format', '{{json .Config.Labels}}', image]);
  proc.stdout.on('data', d => { out += d; });
  proc.on('error', () => console.warn(`[sources] tilemaker image ${image}: docker CLI not available`));
  proc.on('close', code => {
    if (code !== 0) return console.warn(`[sources] tilemaker image ${image}: not built yet`);
    let source;
    try { source = JSON.parse(out)?.['org.vectormapforge.source']; } catch {}
    console.log(`[sources] tilemaker image ${image}: built from ${source || 'a source not recorded (built before source labels)'}`);
  });
}

async function provisionStyles() {
  const brightDir = path.join(TILESERVER_ROOT, 'styles/osm-bright');
  const what = `osm-bright style ${OSM_BRIGHT_VERSION}`;
  if (fs.existsSync(path.join(brightDir, 'style.json'))) {
    console.log(`[sources] osm-bright style: already in the data volume, nothing fetched`);
    return;
  }
  console.log('Provisioning osm-bright style...');
  // Pinned to a release, so every install gets the same style (see docs/dependencies.md).
  // Unpacked aside first: style.json is checked before anything reaches the data volume.
  const unpacked = '/tmp/osm-bright';
  await fetchFirst(what, SOURCE_OWNERS.map(owner =>
    `https://github.com/${owner}/osm-bright-gl-style/archive/refs/tags/${OSM_BRIGHT_VERSION}.tar.gz`),
    '/tmp/osm-bright.tar.gz', async file => {
      fs.rmSync(unpacked, { recursive: true, force: true });
      fs.mkdirSync(unpacked, { recursive: true });
      try { await sh(`tar -xzf "${file}" -C "${unpacked}" --strip-components=1`); }
      catch { return 'not a readable archive'; }
      return checksumProblem(what, path.join(unpacked, 'style.json'), STYLE_JSON_SHA256[OSM_BRIGHT_VERSION]);
    });
  fs.mkdirSync(brightDir, { recursive: true });
  // cp, not rename: /tmp can be another volume than the data.
  await sh(`cp -R "${unpacked}/." "${brightDir}/" && rm -rf "${unpacked}" /tmp/osm-bright.tar.gz`);
  const styleJson = JSON.parse(fs.readFileSync(path.join(brightDir, 'style.json'), 'utf8'));
  styleJson.glyphs = '{fontstack}/{range}.pbf';
  if (styleJson.sources?.openmaptiles) styleJson.sources.openmaptiles.url = 'mbtiles://openmaptiles';
  fs.writeFileSync(path.join(brightDir, 'style.json'), JSON.stringify(styleJson, null, 2));
  console.log('osm-bright style provisioned.');
}

async function provisionFonts() {
  const fontFile = path.join(TILESERVER_ROOT, 'fonts/Noto Sans Regular/0-255.pbf');
  if (fs.existsSync(fontFile) && fs.statSync(fontFile).size >= 1000) {
    console.log(`[sources] Noto Sans fonts: already in the data volume, nothing fetched`);
    return;
  }
  console.log('Provisioning Noto Sans fonts...');
  const what = `Noto Sans fonts ${FONTS_VERSION}`;
  await fetchFirst(what, SOURCE_OWNERS.map(owner =>
    `https://github.com/${owner}/fonts/releases/download/${FONTS_VERSION}/noto-sans.zip`),
    '/tmp/noto-sans.zip', file => checksumProblem(what, file, FONTS_ZIP_SHA256[FONTS_VERSION]));
  await sh(`unzip -o /tmp/noto-sans.zip -d "${TILESERVER_ROOT}/fonts/" && rm /tmp/noto-sans.zip`);
  console.log('Fonts provisioned.');
}

// The Docker volume mounted at `dir` in this container, so the Tilemaker container gets the
// same one: a renamed or test volume included, not always the default name. Falls back to
// `fallback` when Docker cannot tell (HOSTNAME is the container id under Docker).
function ownVolume(dir, fallback) {
  return new Promise(resolve => {
    let out = '';
    const proc = spawn('docker', ['inspect', '--format', '{{json .Mounts}}', process.env.HOSTNAME || '']);
    proc.stdout.on('data', d => { out += d; });
    proc.on('error', () => resolve(fallback));
    proc.on('close', code => {
      let mount;
      try { mount = code === 0 && JSON.parse(out).find(m => m.Type === 'volume' && m.Destination === dir); } catch {}
      resolve(mount?.Name || fallback);
    });
  });
}

// ── Coastline ─────────────────────────────────────────────────────────────────
// OSM has no sea polygons, only coastlines: the sea comes from the water polygons that
// osmdata.openstreetmap.de makes from them (OSM data, ODbL like the rest). Tilemaker's config
// reads coastline/water_polygons.shp; without it a region is built with no sea at all. Fetched
// on the first build (about 910 MB zipped, 1.2 GB unpacked) into sources/ in the data volume
// and kept; a build goes on without the sea if it cannot be had. Desktop mode only.
const COASTLINE_URL = 'https://osmdata.openstreetmap.de/download/water-polygons-split-4326.zip';
const SOURCES_DIR = path.join(DATA_DIR, 'sources');
async function ensureCoastline(log) {
  const dir = path.join(SOURCES_DIR, 'coastline');
  if (fs.existsSync(path.join(dir, 'water_polygons.shp'))) {
    log('Coastline: already in the data volume');
    return true;
  }
  const zip = path.join(TEMP_DIR, 'water-polygons.zip');
  const unpacked = `${dir}.tmp`;
  try {
    log(`Coastline: fetching ${COASTLINE_URL} (first build only)`);
    await downloadFile(COASTLINE_URL, zip, (pct, cur, tot) => {
      currentTask.status = `Coastline (first build only): ${pct}% (${(cur / 1048576).toFixed(0)} / ${(tot / 1048576).toFixed(0)} MB)`;
    });
    if (currentTask?.aborted) throw new Error('Aborted');
    currentTask.status = 'Unpacking coastline...';
    fs.rmSync(unpacked, { recursive: true, force: true });
    await sh(`unzip -q -o -j "${zip}" -d "${unpacked}"`);
    if (!fs.existsSync(path.join(unpacked, 'water_polygons.shp'))) throw new Error('water_polygons.shp not in the archive');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(unpacked, dir);
    console.log(`[sources] coastline: fetched from ${COASTLINE_URL}`);
    log('Coastline: ready');
    return true;
  } catch (e) {
    if (currentTask?.aborted) throw e;
    console.warn(`[sources] coastline: not available (${e.message}); building without the sea`);
    log(`Coastline not available (${e.message}); building without the sea`);
    fs.rmSync(unpacked, { recursive: true, force: true });
    return false;
  } finally {
    fs.unlink(zip, () => {});
  }
}

// ── Build helpers ─────────────────────────────────────────────────────────────
let currentTask = null;

function runCommand(command, args, onLog) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args);
    if (currentTask) currentTask.process = proc;
    proc.stdout.on('data', d => onLog?.(d.toString()));
    proc.stderr.on('data', d => onLog?.(d.toString()));
    proc.on('close', code => {
      if (currentTask) currentTask.process = null;
      if (code === 0) resolve();
      else if (currentTask?.aborted) reject(new Error('Task cancelled by user'));
      else reject(new Error(`Failed with code ${code}`));
    });
  });
}

function downloadFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    const get = url.startsWith('https') ? https.get : http.get;
    const request = get(url, (res) => {
      // Every redirect kind: Geofabrik answers 307 (to the dated file), which was saved as an
      // empty PBF when only 301/302 were followed.
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        file.close();
        return resolve(downloadFile(new URL(res.headers.location, url).toString(), dest, onProgress));
      }
      if (res.statusCode !== 200) {
        res.resume();
        file.close();
        fs.unlink(dest, () => {});
        return reject(new Error(`Download failed: HTTP ${res.statusCode} for ${url}`));
      }
      const total = parseInt(res.headers['content-length'], 10);
      let downloaded = 0, lastPercent = -1;
      res.on('data', chunk => {
        downloaded += chunk.length;
        if (total) {
          const pct = Math.floor((downloaded / total) * 100);
          if (pct !== lastPercent) { lastPercent = pct; onProgress?.(pct, downloaded, total); }
        }
      });
      res.pipe(file);
      file.on('finish', () => { file.close(); resolve(); });
    });
    request.on('error', e => { fs.unlink(dest, () => {}); reject(e); });
    if (currentTask) currentTask.request = request;
  });
}

// ── URL helper ────────────────────────────────────────────────────────────────
function getPublicOrigin(req) {
  return PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
}

// ── Access keys ───────────────────────────────────────────────────────────────
// Who may use the public port. "open" (the default) lets everyone in, as before; "keys" lets
// in only requests with an enabled key, given as ?key=, `Authorization: Bearer <key>` or
// `X-API-Key: <key>`. A key may be limited to sites (the browser's Origin, or Referer when
// there is none); without sites it works anywhere. The site is what the client says about
// itself: it keeps a key copied from a web page from working on another site, but a program
// outside a browser can send any header.
// Kept in keys.json in the data volume, apart from db.json; not in exports. The admin port
// needs no key. Rules and storage: access-keys.js. See README "Access Keys".
const OPEN_PATHS = new Set(['/health', '/favicon.ico', '/favicon.svg', '/viewer.html', '/attribution.js']);
const access = new AccessKeys(path.join(DATA_DIR, 'keys.json'));
console.log(`[access] public port: ${access.mode === 'keys' ? 'keys only' : 'open to everyone'}`);
// Where maps show their credits: for everyone, or as a key says (attribution.js).
const attribution = new Attribution(path.join(DATA_DIR, 'attribution.json'));
// Sums of the requests to the public port, for the Usage page (usage.js).
const usage = new Usage(path.join(DATA_DIR, 'usage.db'));
setInterval(() => {
  try { access.tick(); } catch (e) { console.error('[access]', e.message); }
  try { usage.flush(); } catch (e) { console.error('[usage]', e.message); }
}, 60000).unref();
// `docker stop`: write what is still in memory.
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  try { access.tick(); } catch (e) { console.error('[access]', e.message); }
  try { usage.close(); } catch (e) { console.error('[usage]', e.message); }
  process.exit(0);
});

// A site entry is an origin (https://maps.example.com, tauri://localhost), a host name that
// matches it with any scheme and port (example.com), or either with "*." for its subdomains.
function siteMatches(entry, origin) {
  let u;
  try { u = new URL(origin); } catch { return false; }
  const e = entry.toLowerCase();
  const hostMatches = (pattern, host) =>
    pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern;
  if (!e.includes('://')) return hostMatches(e, u.hostname);
  const [scheme, rest] = e.split('://');
  if (`${scheme}:` !== u.protocol) return false;
  const [host, port] = rest.replace(/\/.*$/, '').split(':');
  if (!hostMatches(host, u.hostname)) return false;
  return (port || '') === (u.port || '');
}
function requestOrigin(req) {
  if (req.get('origin') && req.get('origin') !== 'null') return req.get('origin');
  try { return new URL(req.get('referer')).origin; } catch { return null; }
}
function requestKey(req) {
  if (typeof req.query.key === 'string' && req.query.key) return { key: req.query.key, inQuery: true };
  const auth = req.get('authorization');
  if (auth && /^bearer\s+/i.test(auth)) return { key: auth.replace(/^bearer\s+/i, '').trim() };
  if (req.get('x-api-key')) return { key: req.get('x-api-key').trim() };
  return null;
}

// Which key a request came with, and why that key does not let it in (null if it does).
function judgeKey(req) {
  const given = requestKey(req);
  if (!given) return { reason: 'missing' };
  const entry = access.find(given.key);
  if (!entry) return { reason: 'unknown' };
  const status = access.statusOf(entry);
  if (status !== 'active') return { entry, reason: status };
  const sites = entry.sites || [];
  if (sites.length) {
    // The server's own address (its viewer) is always allowed.
    const origin = requestOrigin(req);
    const ok = origin && (origin === getPublicOrigin(req) || sites.some(s => siteMatches(s, origin)));
    if (!ok) return { entry, reason: 'site', origin };
  }
  return { entry, given, reason: null };
}

// Public port only: the admin port marks its requests (req.fromAdminPort); they are neither
// checked nor counted. While the map is open to everyone a good key is still noted, so that
// the Usage page shows who sends one before the map is closed to the others.
function checkAccess(req, res, next) {
  if (req.fromAdminPort || req.method === 'OPTIONS' || OPEN_PATHS.has(req.path)) return next();
  const { entry, given, reason, origin } = judgeKey(req);
  if (reason && access.mode === 'keys') {
    usage.refused(entry?.id || '', reason);
    if (reason === 'missing') return res.status(401).json({ error: 'An access key is required (?key=, Authorization: Bearer, or X-API-Key)' });
    if (reason === 'site') return res.status(403).json({ error: `This key is not allowed from ${origin || 'a request that names no site'}` });
    return res.status(401).json({ error: 'This access key is unknown, disabled, expired or revoked' });
  }
  if (!reason) {
    access.touch(entry);
    req.keyEntry = entry;
    if (given.inQuery) req.accessKey = given.key;
  }
  const { path } = req;
  res.on('finish', () => {
    const bytes = req.method === 'HEAD' ? 0 : Number(res.getHeader('content-length')) || 0;
    usage.served(reason ? '' : entry.id, path, res.statusCode, bytes);
  });
  next();
}
// The URLs a style or TileJSON gives out carry the key it was asked for with, so a map that
// opens style.json?key=... gets its tiles, fonts and sprites with it too.
function withKey(req, url) {
  return req.accessKey ? `${url}${url.includes('?') ? '&' : '?'}key=${encodeURIComponent(req.accessKey)}` : url;
}
// Behind keys, responses are not for shared caches (a CDN would keep serving a revoked key).
function cacheFor(seconds) {
  return access.mode === 'keys' ? `private, max-age=${seconds}` : `public, max-age=${seconds}`;
}

// ── Public app ────────────────────────────────────────────────────────────────
const publicApp = express();
// Honor X-Forwarded-Proto/Host from the TLS-terminating proxy (Cloudflare Tunnel, NPM)
// so generated URLs in style.json/TileJSON use the client-facing https origin.
// Spoofed headers only affect the spoofer's own response, so blanket trust is acceptable.
publicApp.set('trust proxy', true);
publicApp.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') {
    // A browser asks first when a page sends the key in a header.
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, X-API-Key');
    res.setHeader('Access-Control-Max-Age', '86400');
    return res.status(204).end();
  }
  next();
});
publicApp.use(checkAccess);

const tileserverUrl = process.env.TILESERVER_URL || 'http://localhost:8080';

publicApp.get('/favicon.ico', (req, res) => res.redirect('/favicon.svg'));
publicApp.get('/favicon.svg',  (req, res) => res.sendFile(path.join(__dirname, 'public/favicon.svg')));
publicApp.get('/viewer.html',  (req, res) => res.sendFile(path.join(__dirname, 'public/viewer.html')));
publicApp.get('/attribution.js', (req, res) => res.sendFile(path.join(__dirname, 'public/attribution.js'), { headers: { 'Cache-Control': 'no-cache' } }));
publicApp.get('/health', (req, res) => res.json({ status: 'healthy', timestamp: new Date().toISOString() }));
publicApp.use('/sprites', express.static(path.join(__dirname, 'public/sprites'), {
  setHeaders: res => res.setHeader('Cache-Control', cacheFor(86400)),
}));
// Where built regions carry their own sea: the basemap's coarse sea is hidden there
// (basemap-coverage), so its coastline does not cover the region's land.
publicApp.get('/basemap/coverage.geojson', (req, res) => {
  const features = Object.entries(db.regions)
    .filter(([, r]) => r.ocean)
    .map(([id]) => dataBounds(id, { withSea: true }))
    .filter(Boolean)
    .map(([w, s, e, n]) => ({ type: 'Feature', properties: {},
      geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } }));
  res.set('Cache-Control', 'no-cache');
  res.json({ type: 'FeatureCollection', features });
});
publicApp.use('/basemap', express.static(path.join(__dirname, 'public/basemap'), {
  setHeaders: res => res.setHeader('Cache-Control', cacheFor(86400)),
}));

// Global merged tile endpoint — queries all loaded MBTiles in sequence, returns first match.
// Enables seamless cross-region maps without per-region style switching.
publicApp.get('/data/global.json', (req, res) => {
  const origin = getPublicOrigin(req);
  res.json({
    tilejson: '3.0.0',
    id: 'global',
    name: 'Global (all regions merged)',
    tiles: [withKey(req, `${origin}/data/global/{z}/{x}/{y}.pbf`)],
    minzoom: 0,
    maxzoom: 14,
    format: 'pbf',
    ...extentFields(globalDataBounds(), [-180, -85, 180, 85], [0, 0, 2]),
    attribution: CREDITS_HTML,
  });
});

publicApp.get('/data/global/:z/:x/:y.pbf', (req, res) => {
  const { z, x, y } = req.params;
  let zi = parseInt(z), xi = parseInt(x), yi = parseInt(y);
  if (zi > 14) { const s = zi - 14; xi >>= s; yi >>= s; zi = 14; }
  const tmsY = (1 << zi) - 1 - yi;

  const tileBuffers = [];
  const relevantRegions = getRelevantRegionsForTile(zi, xi, yi);
  
  for (const regionId of relevantRegions) {
    try {
      const mdb = getMbtilesDb(regionId);
      if (!mdb) continue;
      const row = mdb.query('SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?').get(zi, xi, tmsY);
      if (row) tileBuffers.push(Buffer.from(row.tile_data));
    } catch (e) {}
  }
  
  if (tileBuffers.length === 0) {
    const globalDb = getGlobalMbtilesDb();
    if (globalDb) {
      try {
        const row = globalDb.query('SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?').get(zi, xi, tmsY);
        if (row) tileBuffers.push(Buffer.from(row.tile_data));
      } catch (e) {
        console.error('Error querying global.mbtiles:', e.message);
      }
    }
  }

  if (tileBuffers.length === 0) return res.status(204).end();

  res.set('Content-Type', 'application/x-protobuf');
  res.set('Content-Encoding', 'gzip');
  res.set('Cache-Control', cacheFor(86400));

  const largestTile = tileBuffers.reduce((largest, current) => 
    current.length > largest.length ? current : largest
  );
  return res.send(largestTile);
});

publicApp.get('/data/:id.json', (req, res) => {
  const mdb = getMbtilesDb(req.params.id);
  if (!mdb) return res.status(404).json({ error: 'Region not found' });
  try {
    const meta = {};
    mdb.query('SELECT name, value FROM metadata').all().forEach(r => { meta[r.name] = r.value; });
    const origin = getPublicOrigin(req);
    res.json({
      tilejson:    '3.0.0',
      id:          req.params.id,
      name:        meta.name || req.params.id,
      description: meta.description || '',
      minzoom:     parseInt(meta.minzoom) || 0,
      maxzoom:     parseInt(meta.maxzoom) || 14,
      format:      meta.format || 'pbf',
      tiles:       [withKey(req, `${origin}/data/${req.params.id}/{z}/{x}/{y}.pbf`)],
      ...extentFields(dataBounds(req.params.id),
        meta.bounds ? meta.bounds.split(',').map(Number) : [-180, -85, 180, 85],
        meta.center ? meta.center.split(',').map(Number) : [0, 0, 2]),
      attribution: creditsOf(meta.attribution),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

publicApp.get('/data/:id/:z/:x/:y.pbf', (req, res) => {
  const { id, z, x, y } = req.params;
  const mdb = getMbtilesDb(id);
  if (!mdb) return res.status(404).send('Region not found');
  try {
    let zi = parseInt(z), xi = parseInt(x), yi = parseInt(y);
    if (zi > 14) { const s = zi - 14; xi >>= s; yi >>= s; zi = 14; }
    const tmsY = (1 << zi) - 1 - yi;
    const row = mdb.query('SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?').get(zi, xi, tmsY);
    if (!row) return res.status(204).end();
    res.set('Content-Type', 'application/x-protobuf');
    res.set('Content-Encoding', 'gzip');
    res.set('Cache-Control', cacheFor(86400));
    res.send(Buffer.from(row.tile_data));
  } catch (e) { res.status(500).send(e.message); }
});

// World basemap under the built regions: Natural Earth oceans, country borders and names
// (public domain; manager/public/basemap, made by scripts/build-basemap.py). Without it a map
// is blank around the regions. It is coarse (1:50m), so it fades out as one zooms in and the
// region's own data takes over. Added when a style is served, so existing styles get it too.
function addBasemap(style, origin, req) {
  if (!Array.isArray(style.layers) || style.sources?.['basemap-ocean']) return style;
  const fade = (from, to) => ['interpolate', ['linear'], ['zoom'], from, 1, to, 0];
  const water = style.layers.find(l => l.id === 'water')?.paint?.['fill-color'] || 'hsl(210, 67%, 85%)';
  const countryFont = style.layers.find(l => l.id === 'place-country-1')?.layout?.['text-font'] || ['Noto Sans Bold'];
  const land = style.layers.find(l => l.type === 'background')?.paint?.['background-color'] || '#f8f4f0';
  for (const name of ['ocean', 'borders', 'country-labels', 'coverage']) {
    style.sources[`basemap-${name === 'country-labels' ? 'labels' : name}`] =
      { type: 'geojson', data: withKey(req, `${origin}/basemap/${name}.geojson`) };
  }
  const below = [
    { id: 'basemap-ocean', type: 'fill', source: 'basemap-ocean', maxzoom: 12,
      paint: { 'fill-color': water, 'fill-opacity': fade(9, 12) } },
    // Land colour over regions built with their own sea, which then shows from the region.
    { id: 'basemap-coverage', type: 'fill', source: 'basemap-coverage',
      paint: { 'fill-color': land } },
    { id: 'basemap-borders', type: 'line', source: 'basemap-borders', maxzoom: 10,
      paint: { 'line-color': 'hsl(248, 7%, 66%)', 'line-opacity': fade(7, 10),
               'line-width': ['interpolate', ['linear'], ['zoom'], 0, 0.6, 4, 1.2, 8, 1.6] } },
  ];
  const labels = { id: 'basemap-country-labels', type: 'symbol', source: 'basemap-labels', maxzoom: 7,
    filter: ['<=', ['get', 'min_zoom'], ['+', ['zoom'], 1.5]],
    layout: { 'text-field': ['get', 'name'], 'text-font': countryFont, 'symbol-sort-key': ['get', 'rank'],
              'text-size': ['interpolate', ['linear'], ['zoom'], 1, 10, 6, 14], 'text-max-width': 6 },
    paint: { 'text-color': '#556', 'text-halo-color': 'rgba(255,255,255,0.8)', 'text-halo-width': 1.2 } };
  // Oceans and borders right above the background; names just below the region's own
  // country names, which win where both are.
  const bg = style.layers.findIndex(l => l.type === 'background');
  style.layers.splice(bg + 1, 0, ...below);
  const regionNames = style.layers.findIndex(l => l.id.startsWith('place-country'));
  style.layers.splice(regionNames >= 0 ? regionNames : style.layers.length, 0, labels);
  return style;
}

publicApp.get('/styles/:id/style.json', (req, res) => {
  const regionId = req.params.id.replace(/-pretty$/, '');
  const stylePath = path.join(TILESERVER_ROOT, 'styles', regionId, 'style.json');
  if (!fs.existsSync(stylePath)) return res.status(404).json({ error: `Style not found: ${regionId}` });
  try {
    const style = JSON.parse(fs.readFileSync(stylePath, 'utf8'));
    const origin = getPublicOrigin(req);
    for (const src of Object.values(style.sources || {})) {
      if (typeof src.url === 'string' && src.url.startsWith('mbtiles://')) {
        src.url = withKey(req, `${origin}/data/${src.url.slice('mbtiles://'.length)}.json`);
      }
    }
    if (style.sprite) style.sprite = withKey(req, `${origin}/sprites/sprite`);
    style.glyphs = withKey(req, `${origin}/fonts/{fontstack}/{range}.pbf`);
    // Where and what to credit, for the page or app that draws the map.
    style.metadata = { ...style.metadata, 'vectormapforge:attribution': attribution.forKey(req.keyEntry) };
    // It differs by key, and a change in the dashboard shows at the next load.
    res.set('Cache-Control', 'no-cache');
    res.set('Vary', 'Authorization, X-API-Key');
    res.json(addBasemap(style, origin, req));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

publicApp.get('/fonts/:fontstack/:range.pbf', (req, res) => {
  const fontPath = path.join(TILESERVER_ROOT, 'fonts', req.params.fontstack, `${req.params.range}.pbf`);
  if (!fs.existsSync(fontPath)) return res.status(404).send('Font not found');
  res.set('Content-Type', 'application/x-protobuf');
  res.set('Cache-Control', cacheFor(86400));
  res.sendFile(fontPath);
});

publicApp.get('/data.json', (req, res) => {
  const origin = getPublicOrigin(req);
  const sources = [];
  
  sources.push({
    tilejson: '3.0.0',
    id: 'global',
    tiles: [withKey(req, `${origin}/data/global/{z}/{x}/{y}.pbf`)],
    name: 'Global (all regions merged)',
    attribution: CREDITS_HTML,
    minzoom: 0,
    maxzoom: 14,
    ...extentFields(globalDataBounds(), [-180, -85, 180, 85], [0, 0, 2]),
  });
  
  const mbtilesDir = path.join(DATA_DIR, 'mbtiles');
  if (fs.existsSync(mbtilesDir)) {
    for (const file of fs.readdirSync(mbtilesDir)) {
      if (!file.endsWith('.mbtiles') || file === 'global.mbtiles' || file.endsWith('_temp.mbtiles')) continue;
      const id = file.replace('.mbtiles', '');
      try {
        const mdb = getMbtilesDb(id);
        if (!mdb) continue;
        const meta = {};
        mdb.query('SELECT name, value FROM metadata').all().forEach(r => { meta[r.name] = r.value; });
        sources.push({
          tilejson: '3.0.0',
          id: id,
          tiles: [withKey(req, `${origin}/data/${id}/{z}/{x}/{y}.pbf`)],
          name: meta.name || id,
          description: meta.description || '',
          attribution: creditsOf(meta.attribution),
          minzoom: parseInt(meta.minzoom) || 0,
          maxzoom: parseInt(meta.maxzoom) || 14,
          ...extentFields(dataBounds(id),
            meta.bounds ? meta.bounds.split(',').map(Number) : [-180, -85, 180, 85],
            meta.center ? meta.center.split(',').map(Number) : [0, 0, 2]),
        });
      } catch (e) {}
    }
  }
  
  res.json(sources);
});

// Mounted at the root with pathFilter: since http-proxy-middleware v3 a mount path given to
// app.use() is stripped before proxying, and tileserver-rs expects the full /data/... path.
publicApp.use(createProxyMiddleware({
  target: tileserverUrl,
  changeOrigin: true,
  pathFilter: '/data'
}));

// ── Admin login ───────────────────────────────────────────────────────────────
// Everything on the admin port needs a login, so the port stays safe if it is ever opened
// beyond 127.0.0.1 (ADMIN_BIND). The account is kept in admin.json in the data volume; the
// first start makes admin@example.com / changeme, which must be changed at the first login
// (until then only the account page works). Forgotten password: delete admin.json and
// restart, which brings the default back. Sessions live in memory: a restart logs everyone out.
const ADMIN_PATH = path.join(DATA_DIR, 'admin.json');
const DEFAULT_ADMIN_EMAIL = 'admin@example.com';
const DEFAULT_ADMIN_PASSWORD = 'changeme';
const SESSION_COOKIE = 'vmf_session';
const SESSION_DAYS = 7;
const nodeCrypto = require('crypto');

function hashPassword(password, salt = nodeCrypto.randomBytes(16).toString('hex')) {
  return { salt, hash: nodeCrypto.scryptSync(password, salt, 64).toString('hex') };
}
function passwordMatches(password, account) {
  const given = Buffer.from(hashPassword(password, account.salt).hash, 'hex');
  const kept = Buffer.from(account.hash, 'hex');
  return given.length === kept.length && nodeCrypto.timingSafeEqual(given, kept);
}
function saveAdmin() {
  const tmp = `${ADMIN_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(admin, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, ADMIN_PATH);
}
let admin;
try {
  admin = JSON.parse(fs.readFileSync(ADMIN_PATH, 'utf8'));
  if (!admin.email || !admin.hash || !admin.salt) throw new Error('incomplete account');
} catch (e) {
  if (e.code !== 'ENOENT') {
    const aside = `${ADMIN_PATH}.unreadable-${Date.now()}`;
    try { fs.renameSync(ADMIN_PATH, aside); } catch {}
    console.error(`[admin] ${ADMIN_PATH} could not be read (${e.message}); moved to ${aside}`);
  }
  admin = { email: DEFAULT_ADMIN_EMAIL, ...hashPassword(DEFAULT_ADMIN_PASSWORD), mustChange: true };
  saveAdmin();
  console.log(`[admin] login: ${DEFAULT_ADMIN_EMAIL} / ${DEFAULT_ADMIN_PASSWORD} (to be changed at the first login)`);
}

const sessions = new Map(); // token → expiry (ms)
function sessionOf(req) {
  const token = (req.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  const expiry = token && sessions.get(token);
  if (!expiry) return null;
  if (expiry < Date.now()) { sessions.delete(token); return null; }
  sessions.set(token, Date.now() + SESSION_DAYS * 86400000);
  return token;
}
function setSessionCookie(req, res, token, maxAgeSeconds) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${req.secure ? '; Secure' : ''}`);
}
// Failed logins: 10 from one address, or 100 from all together, in 15 minutes, then wait.
// The overall limit holds when addresses cannot be told apart or are made up (the address
// comes from X-Forwarded-For behind a proxy, which a client can fill in itself).
const loginFailures = new Map();
const ALL_ADDRESSES = '*';
function tooManyFailures(ip) {
  const over = (key, limit) => { const f = loginFailures.get(key); return f && f.until > Date.now() && f.count >= limit; };
  return over(ip, 10) || over(ALL_ADDRESSES, 100);
}
function noteFailure(ip) {
  for (const key of [ip, ALL_ADDRESSES]) {
    const f = loginFailures.get(key);
    if (!f || f.until < Date.now()) loginFailures.set(key, { count: 1, until: Date.now() + 15 * 60000 });
    else f.count++;
  }
  if (loginFailures.size > 10000) for (const [k, f] of loginFailures) if (f.until < Date.now()) loginFailures.delete(k);
}

// What works without a login, and what works before the default password is changed.
const AUTH_FREE = new Set(['/login.html', '/favicon.svg', '/favicon.ico', '/api/health', '/api/auth/login', '/api/auth/me']);
const BEFORE_CHANGE = new Set(['/account.html', '/auth.js', '/api/auth/account', '/api/auth/logout']);
function requireLogin(req, res, next) {
  if (AUTH_FREE.has(req.path)) return next();
  const wantsPage = req.method === 'GET' && !req.path.startsWith('/api/') && (req.get('accept') || '').includes('text/html');
  if (!sessionOf(req)) {
    if (wantsPage) return res.redirect(`/login.html?next=${encodeURIComponent(req.originalUrl)}`);
    return res.status(401).json({ error: 'Login required' });
  }
  if (admin.mustChange && !BEFORE_CHANGE.has(req.path)) {
    if (wantsPage) return res.redirect('/account.html');
    return res.status(403).json({ error: 'Change the default login first', mustChange: true });
  }
  next();
}

// ── Admin app ─────────────────────────────────────────────────────────────────
const adminApp = express();
adminApp.set('trust proxy', true);
adminApp.use(express.json());
adminApp.use(requireLogin);
adminApp.get('/api/health', (req, res) => res.json({ status: 'healthy', timestamp: new Date().toISOString() }));

adminApp.post('/api/auth/login', (req, res) => {
  const ip = req.ip;
  if (tooManyFailures(ip)) return res.status(429).json({ error: 'Too many failed logins; try again in 15 minutes' });
  const { email, password } = req.body ?? {};
  if (typeof email !== 'string' || typeof password !== 'string'
      || email.trim().toLowerCase() !== admin.email.toLowerCase() || !passwordMatches(password, admin)) {
    noteFailure(ip);
    console.warn(`[admin] failed login from ${ip}`);
    return res.status(401).json({ error: 'Wrong email or password' });
  }
  loginFailures.delete(ip);
  const token = nodeCrypto.randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + SESSION_DAYS * 86400000);
  setSessionCookie(req, res, token, SESSION_DAYS * 86400);
  res.json({ ok: true, mustChange: !!admin.mustChange });
});
adminApp.post('/api/auth/logout', (req, res) => {
  const token = sessionOf(req);
  if (token) sessions.delete(token);
  setSessionCookie(req, res, '', 0);
  res.json({ ok: true });
});
adminApp.get('/api/auth/me', (req, res) => {
  if (!sessionOf(req)) return res.status(401).json({ loggedIn: false });
  res.json({ loggedIn: true, email: admin.email, mustChange: !!admin.mustChange });
});
// Changes the email and/or password; needs the current password. Other sessions end.
adminApp.put('/api/auth/account', (req, res) => {
  const { currentPassword, email, newPassword } = req.body ?? {};
  if (typeof currentPassword !== 'string' || !passwordMatches(currentPassword, admin))
    return res.status(400).json({ error: 'The current password is wrong' });
  const nextEmail = typeof email === 'string' && email.trim() ? email.trim() : admin.email;
  if (!/^[^\s@]+@[^\s@]+$/.test(nextEmail)) return res.status(400).json({ error: 'Not an email address' });
  if (newPassword !== undefined && newPassword !== '') {
    if (typeof newPassword !== 'string' || newPassword.length < 8) return res.status(400).json({ error: 'The new password needs at least 8 characters' });
    if (newPassword === DEFAULT_ADMIN_PASSWORD || newPassword === currentPassword) return res.status(400).json({ error: 'Choose a password other than the current or default one' });
  } else if (admin.mustChange) {
    return res.status(400).json({ error: 'Set a new password' });
  }
  if (admin.mustChange && nextEmail.toLowerCase() === DEFAULT_ADMIN_EMAIL) return res.status(400).json({ error: 'Set your own email instead of the default one' });
  admin.email = nextEmail;
  if (newPassword) Object.assign(admin, hashPassword(newPassword));
  delete admin.mustChange;
  saveAdmin();
  const mine = sessionOf(req);
  for (const t of [...sessions.keys()]) if (t !== mine) sessions.delete(t);
  console.log('[admin] account changed');
  res.json({ ok: true, email: admin.email });
});

adminApp.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public/index.html')));
adminApp.use((req, res, next) => { req.fromAdminPort = true; next(); });
adminApp.use(publicApp);
adminApp.use(express.static(path.join(__dirname, 'public')));
adminApp.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

// Access keys (see "Access keys" above).
const accessApi = handle => (req, res) => {
  try { res.json(handle(req)); } catch (e) {
    if (!(e instanceof KeyError)) console.error('[access]', e);
    res.status(e.status || 500).json({ error: e instanceof KeyError ? e.message : 'The change could not be saved; see the log' });
  }
};
adminApp.get('/api/access', accessApi(() => access.list()));
adminApp.put('/api/access', accessApi(req => {
  access.setMode(req.body?.mode);
  console.log(`[access] public port: ${access.mode === 'keys' ? 'keys only' : 'open to everyone'}`);
  return { mode: access.mode };
}));
// A key may name a preset for its credits: only one that exists.
const withPreset = body => { if (body?.attribution != null) attribution.get(body.attribution); return body; };
adminApp.post('/api/access/keys', accessApi(req => access.create(withPreset(req.body))));
adminApp.patch('/api/access/keys/:id', accessApi(req => access.update(req.params.id, withPreset(req.body))));
adminApp.delete('/api/access/keys/:id', accessApi(req => access.revoke(req.params.id)));
adminApp.post('/api/access/keys/:id/restore', accessApi(req => access.restore(req.params.id)));

// Where maps show their credits (see README "Attribution").
const keysWith = id => access.list().keys.filter(k => k.attribution === id && k.status !== 'revoked').map(k => k.name);
adminApp.get('/api/attribution', accessApi(() => ({
  everyone: attribution.everyone,
  presets: attribution.presets.map(p => ({ ...p, keys: keysWith(p.id) })),
  credits: CREDITS,
})));
adminApp.put('/api/attribution', accessApi(req => { attribution.setEveryone(req.body?.everyone); return { everyone: attribution.everyone }; }));
adminApp.post('/api/attribution/presets', accessApi(req => attribution.create(req.body)));
adminApp.patch('/api/attribution/presets/:id', accessApi(req => attribution.update(req.params.id, req.body)));
adminApp.delete('/api/attribution/presets/:id', accessApi(req => { attribution.remove(req.params.id, keysWith(req.params.id)); return { ok: true }; }));

// The sums of a range with the names of the keys, and the region each busy square lies in.
adminApp.get('/api/usage', (req, res) => {
  try {
    const report = usage.report(req.query.range ?? '7d', Number(req.query.offset ?? 0));
    if (!report) return res.status(503).json({ error: 'Usage is not recorded: usage.db cannot be written (see the log)' });
    const known = new Map(access.list().keys.map(k => [k.id, k]));
    for (const k of report.keys) {
      const { name, hint, status, lastUsed, created } = known.get(k.id) || {};
      Object.assign(k, { name, hint, status, lastUsed, created });
    }
    const regions = Object.entries(db.regions)
      .map(([id, r]) => ({ name: r.name || id, bounds: dataBounds(id) })).filter(r => r.bounds)
      .map(r => ({ ...r, size: (r.bounds[2] - r.bounds[0]) * (r.bounds[3] - r.bounds[1]) }))
      .sort((a, b) => a.size - b.size); // the smallest that fits names it best
    const n = 2 ** report.places.zoom;
    for (const s of report.places.squares.slice(0, 20)) {
      const west = (s.x / n) * 360 - 180, east = ((s.x + 1) / n) * 360 - 180;
      const north = tileYToLat(s.y, n), south = tileYToLat(s.y + 1, n);
      s.region = regions.find(({ bounds: [w, so, e, no] }) => w < east && e > west && so < north && no > south)?.name;
    }
    res.json({ ...report, mode: access.mode });
  } catch (e) {
    if (e instanceof RangeError) return res.status(400).json({ error: e.message });
    console.error('[usage]', e);
    res.status(500).json({ error: 'The usage could not be read; see the log' });
  }
});

adminApp.get('/api/config', (req, res) => {
  res.json({ buildDisabled: BUILD_DISABLED });
});

adminApp.get('/api/sources', (req, res) => {
  res.json(SOURCES.map(s => ({
    id:      s.id,
    name:    s.name,
    desc:    s.desc,
    count:   (regionsBySource[s.id] || []).length,
    mirrors: s.mirrors,
  })));
});

// ── Sizes before a build ──────────────────────────────────────────────────────
// A PBF's size from a HEAD request (following redirects: Geofabrik answers 307), cached for a
// day. null when the server does not say.
const pbfSizeCache = new Map();
const PBF_SIZE_TTL = 24 * 3600 * 1000;
function headSize(url, hops = 0) {
  return new Promise(resolve => {
    if (hops > 5) return resolve(null);
    const lib = url.startsWith('https') ? https : http;
    const req = lib.request(url, { method: 'HEAD', timeout: 10000 }, res => {
      res.resume();
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(headSize(new URL(res.headers.location, url).toString(), hops + 1));
      }
      const len = parseInt(res.headers['content-length'], 10);
      resolve(res.statusCode === 200 && len > 0 ? len : null);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}
async function pbfSize(url) {
  const hit = pbfSizeCache.get(url);
  if (hit && Date.now() - hit.at < PBF_SIZE_TTL) return hit.bytes;
  const bytes = await headSize(url);
  if (bytes) pbfSizeCache.set(url, { bytes, at: Date.now() });
  return bytes;
}

// MBTiles size per PBF byte, from the regions built here (both sizes are known after a
// build). With fewer than two, the range seen across Geofabrik, BBBike and OSM France builds.
function mapSizeRatio() {
  const ratios = Object.entries(db.regions)
    .map(([id, r]) => {
      const f = path.join(DATA_DIR, 'mbtiles', `${id}.mbtiles`);
      return r.pbfBytes > 0 && fs.existsSync(f) ? fs.statSync(f).size / r.pbfBytes : null;
    })
    .filter(x => x && isFinite(x));
  if (ratios.length < 2) return { low: 0.7, high: 1.1, samples: ratios.length };
  return { low: +Math.min(...ratios).toFixed(2), high: +Math.max(...ratios).toFixed(2), samples: ratios.length };
}

// Free bytes on the data volume (df is in every image this runs in).
function freeBytes() {
  try {
    const out = require('child_process').execFileSync('df', ['-Pk', DATA_DIR], { encoding: 'utf8' });
    const cols = out.trim().split('\n').pop().split(/\s+/);
    return parseInt(cols[3], 10) * 1024 || null;
  } catch { return null; }
}

// Body: { items: [{ id, source }] }, the regions on screen. A few HEAD requests at a time.
adminApp.post('/api/sizes', async (req, res) => {
  const items = (req.body?.items || []).slice(0, 100);
  const sizes = {};
  const queue = [...items];
  const worker = async () => {
    for (let it; (it = queue.shift()); ) {
      const region = getRegionById(it.id, it.source);
      sizes[`${it.source}:${it.id}`] = region ? await pbfSize(region.url) : null;
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  res.json({ sizes, ratio: mapSizeRatio(), freeBytes: freeBytes() });
});

adminApp.get('/api/tiles', (req, res) => {
  const mbtilesDir = path.join(DATA_DIR, 'mbtiles');
  const files = fs.existsSync(mbtilesDir)
    ? fs.readdirSync(mbtilesDir).filter(f => f.endsWith('.mbtiles'))
    : [];
  const tiles = files.map(f => {
    const id = f.replace('.mbtiles', '');
    const record = db.regions[id] || {};
    const sourceId = record.sourceId || 'geofabrik';
    const region = getRegionById(id, sourceId);
    return {
      id,
      name:       region?.name || id,
      size:       fs.statSync(path.join(mbtilesDir, f)).size,
      lastUpdate: record.lastUpdate || null,
    };
  });
  tiles.sort((a, b) => a.name.localeCompare(b.name));
  res.json(tiles);
});

adminApp.get('/api/regions', (req, res) => {
  const sourceId = req.query.source || 'geofabrik';
  let sourceRegions = [];
  
  if (sourceId === 'all') {
    const seen = new Set();
    for (const source of SOURCES) {
      for (const r of (regionsBySource[source.id] || [])) {
        if (!seen.has(r.id)) {
          seen.add(r.id);
          sourceRegions.push({ ...r, _source: source.id });
        }
      }
    }
  } else {
    sourceRegions = (regionsBySource[sourceId] || []).map(r => ({ ...r, _source: sourceId }));
  }
  
  const regions = sourceRegions.map(r => {
    const mbtilesPath = path.join(DATA_DIR, 'mbtiles', `${r.id}.mbtiles`);
    const hasMbtiles  = fs.existsSync(mbtilesPath);
    return {
      ...r,
      status:      db.regions[r.id] || {},
      hasMbtiles,
      mbtilesSize: hasMbtiles ? fs.statSync(mbtilesPath).size : 0,
      pbfBytes:    db.regions[r.id]?.pbfBytes || 0,
    };
  });
  regions.sort((a, b) => (b.hasMbtiles ? 1 : 0) - (a.hasMbtiles ? 1 : 0));
  res.json(regions);
});

adminApp.get('/api/status', (req, res) => {
  if (!currentTask) return res.json({ task: null });
  const { process: _p, request: _r, ...taskData } = currentTask;
  taskData.logs = (taskData.logs || '').split('\n').slice(-200).join('\n');
  res.json({ task: taskData });
});

adminApp.post('/api/cancel', (req, res) => {
  if (!currentTask) return res.status(400).json({ error: 'No task running' });
  currentTask.aborted = true;
  currentTask.process?.kill('SIGKILL');
  currentTask.request?.destroy();
  currentTask.status = 'Cancelled';
  currentTask.logs += '\n--- TASK CANCELLED BY USER ---\n';
  res.json({ ok: true });
  setTimeout(() => { currentTask = null; }, 5000);
});

adminApp.post('/api/remove', async (req, res) => {
  const { regionId } = req.body ?? {};
  if (!regionId) return res.status(400).json({ error: 'regionId required' });
  try {
    closeMbtilesDb(regionId);
    const p = path.join(DATA_DIR, 'mbtiles', `${regionId}.mbtiles`);
    if (fs.existsSync(p)) fs.unlinkSync(p);
    delete db.regions[regionId];
    saveDb();
    invalidateRegionBoundsIndex();
    setImmediate(() => buildGlobalMbtiles());
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// The build cache is the coastline data (sources/coastline, see ensureCoastline), shared by
// every build. GET says how big it is; DELETE removes it, and the next build fetches it again.
// Also removes files a Planetiler version left in sources/.
function coastlineCacheBytes() {
  const dir = path.join(SOURCES_DIR, 'coastline');
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).reduce((sum, f) => sum + fs.statSync(path.join(dir, f)).size, 0);
}
adminApp.get('/api/build-cache', (req, res) => res.json({ coastlineBytes: coastlineCacheBytes() }));
adminApp.delete('/api/build-cache', (req, res) => {
  if (currentTask) return res.status(400).json({ error: 'A task is running' });
  const results = [];
  const coastline = path.join(SOURCES_DIR, 'coastline');
  const bytes = coastlineCacheBytes();
  if (fs.existsSync(coastline)) {
    fs.rmSync(coastline, { recursive: true, force: true });
    results.push({ file: 'coastline', bytes, deleted: true });
  } else {
    results.push({ file: 'coastline', deleted: false, reason: 'not found' });
  }
  for (const f of ['lake_centerline.shp.zip', 'water-polygons-split-3857.zip', 'natural_earth_vector.sqlite.zip']) {
    const fp = path.join(SOURCES_DIR, f);
    if (fs.existsSync(fp)) { fs.unlinkSync(fp); results.push({ file: f, deleted: true }); }
  }
  res.json({ results });
});

adminApp.post('/api/check-updates', async (req, res) => {
  const results = [];
  for (const id of Object.keys(db.regions).filter(id => db.regions[id].localMd5)) {
    const record   = db.regions[id];
    const sourceId = record.sourceId || 'geofabrik';
    const source   = getSource(sourceId);
    const region   = getRegionById(id, sourceId);
    if (!region || !source) { results.push({ id, name: id, error: true }); continue; }
    try {
      const remoteMd5 = await source.getMd5(region.url);
      db.regions[id].remoteMd5 = remoteMd5;
      db.regions[id].lastCheck = new Date().toISOString();
      saveDb();
      results.push({ id, name: region.name, hasUpdate: record.localMd5 !== remoteMd5 });
    } catch (e) { results.push({ id, name: region.name, error: e.message }); }
  }
  res.json({ results });
});

adminApp.post('/api/refresh-source', async (req, res) => {
  const sourceId = req.body?.source || 'geofabrik';
  const source = getSource(sourceId);
  if (!source) return res.status(400).json({ error: `Unknown source: ${sourceId}` });
  try {
    regionsBySource[source.id] = await source.fetch();
    fs.writeFileSync(source.cacheFile(), JSON.stringify(regionsBySource[source.id], null, 2));
    res.json({ count: regionsBySource[source.id].length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

adminApp.post('/api/export', (req, res) => {
  const { regionIds } = req.body ?? {};
  if (!regionIds?.length) return res.status(400).json({ error: 'regionIds required' });
  const zip = new AdmZip();
  const exportDb = { regions: {} };
  regionIds.forEach(id => {
    const p = path.join(DATA_DIR, 'mbtiles', `${id}.mbtiles`);
    if (fs.existsSync(p)) {
      zip.addLocalFile(p);
      if (db.regions[id]) exportDb.regions[id] = db.regions[id];
    }
  });
  zip.addFile('db.json', Buffer.from(JSON.stringify(exportDb, null, 2)));
  const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  res.set('Content-Type', 'application/zip');
  res.set('Content-Disposition', `attachment; filename="vectormapforge-export-${ts}.zip"`);
  res.send(zip.toBuffer());
});

adminApp.post('/api/import-files', upload.fields([{ name: 'dbJson', maxCount: 1 }, { name: 'mbtiles', maxCount: 50 }]), async (req, res) => {
  const dbFile       = req.files?.dbJson?.[0];
  const mbtilesFiles = req.files?.mbtiles || [];
  try {
    if (!dbFile)            throw new Error('db.json file is required');
    if (!mbtilesFiles.length) throw new Error('At least one .mbtiles file is required');
    const importDb = JSON.parse(fs.readFileSync(dbFile.path, 'utf8'));
    for (const mbtilesFile of mbtilesFiles) {
      const regionId = mbtilesFile.originalname.replace(/\.mbtiles$/, '');
      const destPath = path.join(DATA_DIR, 'mbtiles', `${regionId}.mbtiles`);
      closeMbtilesDb(regionId);
      fs.copyFileSync(mbtilesFile.path, destPath);
    }
    for (const id in importDb.regions) {
      db.regions[id] = importDb.regions[id];
      generateRegionStyle(id);
    }
    generateRegionStyle('global');
    saveDb();
    invalidateRegionBoundsIndex();
    setImmediate(() => buildGlobalMbtiles());
    res.json({ ok: true, imported: Object.keys(importDb.regions) });
  } catch (e) { res.status(500).json({ error: e.message }); }
  finally {
    if (dbFile) fs.unlink(dbFile.path, () => {});
    for (const f of mbtilesFiles) fs.unlink(f.path, () => {});
  }
});

adminApp.post('/api/import', upload.single('file'), async (req, res) => {
  try {
    const zip = new AdmZip(req.file.path);
    const dbEntry = zip.getEntry('db.json');
    if (!dbEntry) throw new Error('db.json not found in ZIP');
    const importDb = JSON.parse(dbEntry.getData().toString());
    zip.getEntries().forEach(e => {
      if (!e.entryName.endsWith('.mbtiles')) return;
      const regionId = e.entryName.replace('.mbtiles', '');
      closeMbtilesDb(regionId);
      fs.writeFileSync(path.join(DATA_DIR, 'mbtiles', e.entryName), e.getData());
    });
    for (const id in importDb.regions) {
      db.regions[id] = importDb.regions[id];
      generateRegionStyle(id);
    }
    generateRegionStyle('global');
    saveDb();
    invalidateRegionBoundsIndex();
    setImmediate(() => buildGlobalMbtiles());
    res.json({ ok: true, imported: Object.keys(importDb.regions) });
  } catch (e) { res.status(500).json({ error: e.message }); }
  finally { if (req.file) fs.unlink(req.file.path, () => {}); }
});

adminApp.post('/api/regenerate-styles', (req, res) => {
  const mbtilesDir = path.join(DATA_DIR, 'mbtiles');
  if (!fs.existsSync(mbtilesDir)) return res.status(404).json({ error: 'MBTiles directory not found' });
  
  const files = fs.readdirSync(mbtilesDir).filter(f => f.endsWith('.mbtiles') && f !== 'global.mbtiles');
  const results = [];
  
  for (const file of files) {
    const regionId = file.replace('.mbtiles', '');
    try {
      generateRegionStyle(regionId);
      results.push({ id: regionId, generated: true });
    } catch (e) {
      results.push({ id: regionId, generated: false, error: e.message });
    }
  }
  generateRegionStyle('global');
  res.json({ results });
});

adminApp.post('/api/update', async (req, res) => {
  if (BUILD_DISABLED) return res.status(403).json({ error: 'Build is disabled on this instance.' });
  const { regionId, source: sourceId = 'geofabrik', mirror: mirrorId, customMirrorBase } = req.body ?? {};
  const source = getSource(sourceId);
  const region = source ? getRegionById(regionId, sourceId) : null;
  if (!source)   return res.status(400).json({ error: `Unknown source: ${sourceId}` });
  if (!region)   return res.status(400).json({ error: 'Region not found' });
  if (currentTask) return res.status(400).json({ error: 'Another task is running' });

  // Resolve mirror base URL
  const mirrorDef = source.mirrors.find(m => m.id === mirrorId);
  const mirrorBase = mirrorId === 'custom' ? customMirrorBase
    : (mirrorDef?.base || source.canonicalBase);
  const downloadUrl = source.mirrorUrl(region, mirrorBase);

  res.json({ ok: true });

  const pbfPath        = path.join(DATA_DIR, 'pbf', `${region.id}.osm.pbf`);
  const mbtilesPath    = path.join(DATA_DIR, 'mbtiles', `${region.id}.mbtiles`);
  const tmpMbtilesPath = path.join(DATA_DIR, 'mbtiles', `${region.id}_temp.mbtiles`);

  currentTask = { title: `Build · ${region.name}`, region: region.name, regionId: region.id, status: 'Starting...', logs: '', aborted: false };
  const log = m => { if (currentTask) currentTask.logs += m + '\n'; };
  let pbfBytes = 0;

  try {
    currentTask.status = 'Downloading PBF...';
    log(`Downloading ${downloadUrl}...`);
    await downloadFile(downloadUrl, pbfPath, (pct, cur, tot) => {
      if (tot) pbfBytes = tot;
      currentTask.status = `Downloading: ${pct}% (${(cur/1048576).toFixed(1)} / ${(tot/1048576).toFixed(1)} MB)`;
    });

    if (currentTask.aborted) throw new Error('Aborted');

    // MD5 always checked against canonical source
    const remoteMd5 = await source.getMd5(region.url).catch(() => null);

    if (!fs.existsSync(pbfPath)) {
      throw new Error(`PBF file not found at ${pbfPath} — download may have failed silently`);
    }

    currentTask.status = 'Building vectors...';
    const hasCoastline = await ensureCoastline(log);
    if (currentTask.aborted) throw new Error('Aborted');
    currentTask.status = 'Building vectors...';
    const tilemakerImage = process.env.TILEMAKER_IMAGE || 'tilemaker:local-v3.2.0';
    const dataVolume = await ownVolume(DATA_DIR, 'osm_persistent_data');
    const tempVolume = await ownVolume(TEMP_DIR, 'osm_build_temp');
    console.log(`[build] Tilemaker: ${tilemakerImage}, volumes ${dataVolume} and ${tempVolume}`);
    // A source whose PBFs lack a header bounding box gives one (see the osmfr source).
    const bbox = source.bbox ? await source.bbox(region) : null;
    if (bbox) log(`Bounding box: ${bbox.join(',')}`);
    log(`Tilemaker: ${tilemakerImage}, volumes ${dataVolume} and ${tempVolume}`);
    // Use built-in resources from tilemaker image (avoid DinD volume mount issues)
    // Resources are copied to /usr/src/app/resources/ during image build
    await runCommand('docker', [
      'run', '--rm',
      '--entrypoint', '/usr/src/app/tilemaker',
      '-v', `${dataVolume}:${DATA_DIR}`,
      '-v', `${tempVolume}:${TEMP_DIR}`,
      // The config's shapefile paths (coastline/...) are relative to the working directory.
      '-w', SOURCES_DIR,
      tilemakerImage,
      `--input=${pbfPath}`,
      `--output=${tmpMbtilesPath}`,
      `--config=/usr/src/app/resources/config-openmaptiles.json`,
      `--process=/usr/src/app/resources/process-openmaptiles.lua`,
      ...(bbox ? [`--bbox=${bbox.join(',')}`] : []),
      ...(source.tilemakerArgs || []),
      '--fast',
    ], log);

    if (currentTask.aborted) throw new Error('Aborted');

    closeMbtilesDb(region.id);
    fs.renameSync(tmpMbtilesPath, mbtilesPath);
    fs.unlink(pbfPath, () => {});
    db.regions[region.id] = {
      sourceId,
      sourceUrl:  region.url,
      localMd5:   remoteMd5,
      remoteMd5,
      pbfBytes:   pbfBytes || db.regions[region.id]?.pbfBytes || 0,
      // Built with the sea: the viewer then hides the coarse basemap sea over this region.
      ocean:      hasCoastline,
      lastUpdate: new Date().toISOString(),
    };
    saveDb();
    generateRegionStyle(region.id);
    generateRegionStyle('global');
    invalidateRegionBoundsIndex();
    setImmediate(() => buildGlobalMbtiles());

    currentTask.status = 'Completed';
    log('--- DONE ---');
    setTimeout(() => { if (currentTask?.status === 'Completed') currentTask = null; }, 10000);
  } catch (e) {
    if (currentTask) {
      currentTask.status = currentTask.aborted ? 'Cancelled' : 'Error';
      log(`ERROR: ${e.message}`);
    }
    fs.unlink(pbfPath, () => {});
    fs.unlink(tmpMbtilesPath, () => {});
    setTimeout(() => { currentTask = null; }, 20000);
  }
});

// ── Start ─────────────────────────────────────────────────────────────────────
bootstrap();
async function start() {
  logImageSources();
  await Promise.all([
    provisionStyles().catch(e => console.error('Style provisioning failed:', e.message)),
    provisionFonts().catch(e => console.error('Font provisioning failed:', e.message)),
    ...SOURCES.map(s => loadSourceIndex(s).catch(e => console.error(`${s.id} index load failed:`, e.message))),
  ]);
  generateRegionStyle('global');
  setImmediate(() => buildGlobalMbtiles());
  http.createServer(publicApp).listen(PUBLIC_PORT, '0.0.0.0', () =>
    console.log(`Public server  : http://0.0.0.0:${PUBLIC_PORT}`)
  );
  http.createServer(adminApp).listen(ADMIN_PORT, '0.0.0.0', () =>
    console.log(`Admin server   : http://0.0.0.0:${ADMIN_PORT} (Docker restricts to localhost:8051)`)
  );
}
start();
