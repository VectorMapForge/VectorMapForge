# VectorMapForge

Self-hosted OpenStreetMap vector tile server with ultra-low memory footprint. Runs on a $5/month VPS or your laptop.

## Screenshots

| Server Dashboard | Forge (Build Manager) | Map Viewer |
|:---:|:---:|:---:|
| ![Server](images/screenshot_010.png) | ![Forge](images/screenshot_020.png) | ![Map](images/screenshot_030.png) |

| Access Keys | Usage (example data) | Attribution |
|:---:|:---:|:---:|
| ![Access keys](images/screenshot_040.png) | ![Usage](images/screenshot_050.png) | ![Attribution](images/screenshot_060.png) |

## Features

- **Build and serve:** search three free sources of OpenStreetMap extracts, build a region on a
  desktop, export it to a small server ([Quick Start](#quick-start)).
- **Ready to use:** tiles, styles, fonts, icons and a viewer from one port, over a world basemap
  ([World Basemap and Sea](#world-basemap-and-sea)).
- **Login** for the dashboard ([Admin Login](#admin-login)).
- **Access keys** with an end and allowed sites, for a map that is not open to everyone
  ([Access Keys](#access-keys)).
- **Usage:** who uses the map, how much and where, without recording people ([Usage](#usage)).
- **Attribution:** where each map shows its credits, by named presets ([Attribution](#attribution)).

```
┌─────────────────────────────────────────────────────────────────┐
│  Desktop Mode (Build + Serve)                                    │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────┐       │
│  │   Dashboard  │───▶│  Tilemaker   │───▶│  MBTiles     │       │
│  │  (Port 8051) │    │   (C++)      │    │  (Docker Vol)│       │
│  └──────────────┘    └──────────────┘    └──────┬───────┘       │
│        │                                         │               │
│        │         ┌───────────────────────────────┘               │
│        │         ▼                                               │
│        │    ┌──────────────┐                                     │
│        └───▶│   Express    │◀── Browser/MapLibre/Tauri          │
│             │ (Port 8050)  │    ├─/data/* from MBTiles (+Rust)  │
│             └──────────────┘    ├─/styles/*, /fonts/* (static)  │
└─────────────────────────────────────────────────────────────────┘
                               Export
                                  │
                                  ▼
┌─────────────────────────────────────────────────────────────────┐
│  Server Mode (Serve Only) — OCI Free Tier, 1GB RAM               │
│  ┌──────────────┐    ┌──────────────┐                           │
│  │   Dashboard  │◀───│  MBTiles     │                           │
│  │ (Port 8051)  │    │  (Docker Vol)│                           │
│  └──────┬───────┘    └──────┬───────┘                           │
│         │                   │                                    │
│         └───────────┐       │                                    │
│                     ▼       ▼                                    │
│              ┌──────────────┐                                    │
│              │   Express    │◀── Browser/MapLibre               │
│              │ (Port 8050)  │    ├─/data/* from MBTiles (+Rust)  │
│              └──────────────┘                                    │
└─────────────────────────────────────────────────────────────────┘
```

**Components:**
| Service | Technology | Memory | Purpose |
|---------|-----------|--------|---------|
| Express | Bun + Express | ~20MB idle, ~45MB busy | Unified gateway: TileJSON and vector tiles straight from MBTiles, styles, fonts, API |
| tileserver-rs | Rust | ~15MB | Answers the `/data/*` requests Express does not serve itself (internal) |
| Tilemaker | C++ | 2-4GB (build only) | Vector tile generation (desktop only) |

**Commands:**
```bash
make desktop         # Start desktop mode (build + serve)
make server          # Start server mode (serve only)
make down            # Stop all services
make logs            # View logs
make status          # Check status
make config-desktop  # Show the merged compose settings of a mode (also config-server)
make clean           # Remove the containers AND the data volumes (asks; see Backup & Restore)
```

Each mode is a common compose file plus a mode file; plain `docker compose up` does not run
anything on purpose. See [Docker Compose Files](#docker-compose-files).

## Why VectorMapForge?

| Feature | VectorMapForge | Traditional Stack |
|---------|---------------|-------------------|
| **Memory (Serve)** | ~35MB idle, ~60MB busy (Bun + Rust) | 400MB+ (Node.js + JVM always running) |
| **Memory (Build)** | 2-4GB temporary (C++, no JVM overhead) | 400MB+ constant |
| **Server CPU** | Low (Rust tileserver, no JVM overhead) | High (JVM constantly running) |
| **Build** | Desktop only¹ | Anywhere |
| **Cost** | Free tier friendly (serve: 1GB RAM, build: 4GB+ RAM) | Needs paid VPS |

¹ **Why Desktop-only build?** To prevent accidental execution on low-resource VPS servers. Building tiles requires 2-4GB RAM temporarily, which can crash or freeze a $5/month VPS. Always build tiles on your desktop/laptop, then export and import to the server.

## Quick Start

### Desktop — Build Your Own Tiles

```bash
# 1. Clone and start
git clone https://github.com/VectorMapForge/VectorMapForge.git
cd VectorMapForge
make desktop              # macOS/Linux
# mingw32-make desktop   # Windows (Git Bash/MinGW)

# 2. Open dashboard
open http://localhost:8051  # macOS
# xdg-open http://localhost:8051  # Linux
# start http://localhost:8051  # Windows

# 3. Log in with admin@example.com / changeme, then set your own email and password
# 4. Build tiles (Search "monaco" → Download/Build)
```

**Requirements:** Docker Desktop (Docker Compose 2.24 or later), 4GB RAM, 10GB disk (the first
build downloads about 910 MB of coastline data, kept for later builds)

### Server — Serve Pre-built Tiles

⚠️ **Do not build on server!** Build on desktop first, then import.

```bash
# On server:
make server              # macOS/Linux
# mingw32-make server   # Windows (Git Bash/MinGW)
```

**Export from desktop → Import to server:**

1. **Desktop:** Build tiles in dashboard → Click "Export" → Download ZIP
2. **Transfer:** `scp export.zip user@your-server:/tmp/`
3. **Connect:** `ssh -L 8051:localhost:8051 user@your-server`
4. **Open:** http://localhost:8051 → Click "Import" → Select ZIP

**Requirements:** Docker with Docker Compose 2.24 or later, 1GB RAM, 5GB disk

<details>
<summary>Alternative methods (click to expand)</summary>

**Command line (without dashboard):**
```bash
# Log in (each machine has its own login; see Admin Login)
curl -c cookie.txt -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"..."}' http://localhost:8051/api/auth/login

# Export from desktop
curl -b cookie.txt -X POST http://localhost:8051/api/export \
  -H 'Content-Type: application/json' \
  -d '{"regionIds":["monaco"]}' --output export.zip

# Import to server (via SSH tunnel; log in there the same way first)
ssh -L 8051:localhost:8051 user@your-server
curl -b cookie.txt -X POST http://localhost:8051/api/import -F "file=@export.zip"
```

</details>

### Smart Global Tiles

The `/data/global/{z}/{x}/{y}.pbf` endpoint automatically serves the best available tile:
- Queries individual region MBTiles using spatial bounds filtering
- Returns the largest tile when multiple regions overlap (e.g., Monaco + Liechtenstein at zoom 5)
- Falls back to global.mbtiles if no specific region has the tile
- Finds the regions covering a tile from a cached bounds index (one cheap check per region)

### Map Data Sources

The dashboard searches three free sources of OpenStreetMap extracts (ODbL, commercial use
allowed with attribution, see [Data Attribution](#data-attribution)):

| Source | Regions | Notes |
|--------|---------|-------|
| [Geofabrik](https://download.geofabrik.de/) | continents, countries, provinces | default |
| [BBBike](https://download.bbbike.org/osm/bbbike/) | about 240 cities | |
| [OpenStreetMap France](https://download.openstreetmap.fr/extracts/) | about 1,200 regions, finest in Europe | no South Korea; built with `--bbox` and `--skip-integrity` (see [dependencies.md](docs/dependencies.md#openstreetmap-france-extracts)) |

Before a build, search results show the **download size** of each extract and an **estimate of
the map size**; the build dialog adds the space the build needs and the space Docker has free.
The estimate comes from the regions already built (map size / download size), or 0.7–1.1× before
there are two of them.

### World Basemap and Sea

- **World basemap:** under the built regions, every style draws oceans, country borders and
  country names from [Natural Earth](https://www.naturalearthdata.com/) 1:50m (public domain),
  so the map is not blank around them. The files are in the repository
  (`manager/public/basemap/`, 1.4 MB, made by `scripts/build-basemap.py`), so nothing is
  fetched, in either mode. It is coarse, so it fades out as you zoom in (names by z7, borders
  z7–10, sea z9–12) and the regions' own data takes over.
- **Sea:** OSM has coastlines but no sea polygons. On the first build, desktop mode downloads
  the [water polygons](https://osmdata.openstreetmap.de/data/water-polygons.html) made from
  them (about 910 MB, 1.2 GB unpacked, OSM data, ODbL) into `sources/coastline` and keeps them
  for every later build. Each region then carries its own exact sea, and the basemap's coarse
  sea is hidden over it.
  - It adds about 10% to a coastal region (South Korea 302 → 336 MB) and almost nothing
    inland.
  - The server never needs the water polygons: an exported region already holds its sea.
  - **🗑 Clear Build Cache** in the dashboard deletes them; the next build fetches them again.
  - If they cannot be had, a build goes on without the sea.
  - A region built before this has no sea of its own and still shows the coarse one: build
    it again.

## Admin Login

The dashboard (admin port) asks for a login, so it stays safe if the port is ever opened
beyond this computer. The first start creates **admin@example.com / changeme**; the first
login must set another email and a password of at least 8 characters before anything else
works.

- **Change later:** 👤 *Account* at the bottom right of the dashboard (needs the current
  password; logs out every other session).
- **Forgotten password:** delete the account file and restart; the default login comes back:
  ```bash
  docker exec vmf-dashboard rm /data/admin.json && docker restart vmf-dashboard
  ```
- Kept in `admin.json` in the data volume (scrypt hash, not the password). Sessions last 7 days
  and live in memory, so a restart logs everyone out. 10 failed logins from one address block
  it for 15 minutes.
- Over the network, use HTTPS (a TLS proxy in front): over plain HTTP the password crosses the
  network as it is. See [Ports](#ports) for opening the admin port.

## Access Keys

By default anyone who can reach the public port can use the map. **🔑 Access** in the
dashboard switches it to **only with a key** and manages the keys.

- **New key:** give it a name (unique, at most 100 characters) and how long it works: 1 day,
  1 week, 1 month, 1 year or no end. The key, a random UUID (v4), is shown **once**, to copy;
  the server keeps only its hash, so a lost key is replaced by a new one, not looked up.
- **List:** name, last 4 characters, when it was issued, when it expires, when it was last used.
  The name, the allowed sites and the [attribution preset](#attribution) can be changed, the end cannot.
- **Disable / Enable:** switches a key off for a while; it stays in the list.
- **Revoke:** stops a key at once and puts it in the trash. It can be restored from there for
  30 days, then it is deleted for good.
- **Kept** in `keys.json` in the data volume, apart from the tiles: not in exports, so a desktop's
  keys never reach a server. Lost with the volume (`make clean`); in the volume backup.
- **Checked** on the public port for `/data`, `/styles`, `/fonts`, `/sprites` and `/basemap`.
  `/health`, `/viewer.html` and `/attribution.js` stay open (they have no map data). The admin port
  needs a login instead of a key.
- **Behind keys**, responses are marked `private` so a CDN does not keep serving a revoked key.

### Sending the key

| Client | How |
|--------|-----|
| Web page (MapLibre GL JS) | on the style URL: `style: 'https://tiles.example.com/styles/global/style.json?key=KEY'`. The style then gives every URL in it (TileJSON, tiles, fonts, sprites, basemap) with the key, so nothing else is needed. |
| Built-in viewer | `/viewer.html?region=global&key=KEY` |
| App or server | a header: `Authorization: Bearer KEY` or `X-API-Key: KEY` (or `?key=` on the style URL, as above) |

An unknown, disabled, expired or revoked key gets `401`; a key used where it is not allowed gets `403`.

### Limiting a key to sites

Each key can list **allowed sites**; with none it works anywhere. With sites, a request must
come from one of them, as the browser names it in `Origin` (or `Referer` when there is none):

- `https://maps.example.com`: exactly this origin (scheme, host and port).
- `example.com`: this host with any scheme and port.
- `*.example.com`: any subdomain of it (add `example.com` too for the domain itself).
- Web-view apps (Tauri, Capacitor, Electron) have an origin of their own and can be listed the
  same way: `tauri://localhost`, `http://tauri.localhost`, `capacitor://localhost`.
- The server's own address is always allowed, so its viewer works with any key.

Native apps (MapLibre Native on Android and iOS) and servers name no site, so they need a key
without sites.

**What this protects:** a browser cannot lie about its `Origin`, so a key copied from your web
page does not work on another site. A program outside a browser can send any `Origin` or
`Referer`, and a key in a web page or an app can be read by its users. Treat these keys as a way
to know who uses the map and to cut one user off (disable the key, make a new one), not as a
secret. For more, put rate limits in the proxy in front (Nginx Proxy Manager, Cloudflare).

**Behind Nginx Proxy Manager** (tested with its headers): keys, sites and the generated
`https://` URLs work as they are. Leave *Cache Assets* off, or it serves images without the key
check, and give the admin host SSL, since the login cookie is sent over HTTPS only.

## Usage

**📊 Usage** in the dashboard shows how the public port is used, for the last 24 hours, 7 days,
30 days or year: requests over time by key, requests, data and refusals of each key, why
requests were refused, and a map of what was looked at.

- **Only sums are kept**, never single requests: per key and hour (30 days) and per key and day
  (a year); squares of about 30 km per day (30 days) and month (a year), at most 2,000 each. No
  addresses and no keys are recorded; a made-up key only counts as "does not exist".
- **Size:** `usage.db` in the data volume grows with the number of keys, not of requests, and
  stops growing when the oldest sums are deleted: about 4 MB with 20 keys, 11 MB with 100.
- **Before closing the map:** while it is open to everyone, requests with a good key are already
  counted for that key. "Without a key" shows how much would stop working with *Only with a key*.
- **Client cache hits are not counted:** browsers and apps keep tiles for a day and do not ask
  for them again, so the map was looked at more often than the numbers say. The dashboard's own
  maps (admin port) are not counted either.
- Sums are written once a minute and at `docker stop`; a crash loses the last minute. If the file
  cannot be written, the map goes on working without statistics.

## Attribution

The licences of the map ask for its credits, *© OpenMapTiles © OpenStreetMap contributors*, on
every map that is shown. **📍 Attribution** in the dashboard says where:

- **Preset:** a name, one of six positions (top or bottom; left, center or right) and margins of
  0 to 200 pixels. *Default* (bottom right, no margins) is always there; add up to 50 of your own.
  A preset in use cannot be deleted.
- **For everyone:** the preset of requests without a key and of keys without one of their own.
- **For a key:** chosen on the 🔑 Access page, for example to keep clear of an app's buttons.
- **No preset hides the credits.** Kept in `attribution.json` in the data volume, not in exports.

The server only tells where; the page or app that draws the map has to follow. The built-in viewer
does. A change shows when a map is loaded the next time.

**Web page (MapLibre GL JS):**
```html
<script src="https://tiles.example.com/attribution.js"></script>
<script>
  const map = new maplibregl.Map({
    container: 'map',
    style: 'https://tiles.example.com/styles/global/style.json?key=KEY',
    attributionControl: false,
  });
  vmfAttribution(map);
</script>
```
A page that leaves MapLibre's own control on shows the same credits (from the TileJSON) at the
bottom right, without a preset.

**App that draws the credits itself:** read them from `style.json`, and show them as text with their
links:
```json
"metadata": {
  "vectormapforge:attribution": {
    "position": "bottom-right", "marginX": 0, "marginY": 0,
    "credits": [
      { "text": "© OpenMapTiles", "url": "https://openmaptiles.org/" },
      { "text": "© OpenStreetMap contributors", "url": "https://www.openstreetmap.org/copyright" }
    ]
  }
}
```

## Data Management

### Understanding Storage

VectorMapForge uses **Docker named volumes** (not bind mounts):

| Volume | Purpose | Persist? |
|--------|---------|----------|
| `osm_persistent_data` | MBTiles, `db.json`, the admin login (`admin.json`) and access keys (`keys.json`), usage sums (`usage.db`), attribution presets (`attribution.json`), source lists, the coastline data for builds (`sources/coastline`, 1.2 GB, desktop only), styles and fonts; a region's PBF only while it builds | ✅ Yes |
| `osm_build_temp` | Tilemaker's working files during a build (desktop mode only) | Kept, but safe to delete |

**Why volumes?**
- Tilemaker (build) and tileserver (serve) share the same data space
- No host directory pollution (no `./data` in git status)
- Better performance than bind mounts

### Export / Import Workflow

Use the dashboard UI or automate with API:

```bash
# Log in first (see Admin Login), keeping the session cookie
curl -c cookie.txt -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"..."}' http://localhost:8051/api/auth/login

# Export from desktop
curl -b cookie.txt -X POST http://localhost:8051/api/export \
  -H 'Content-Type: application/json' \
  -d '{"regionIds":["monaco","liechtenstein"]}' \
  --output my-tiles.zip

# Import on server (via SSH tunnel, after logging in there)
curl -b cookie.txt -X POST http://localhost:8051/api/import \
  -F "file=@my-tiles.zip"
```

### Backup & Restore

`make clean` deletes the volumes, with every built tile, download and style, for both modes (they
share them). It asks first and goes on only when `delete` is typed; scripts can pass
`make clean CONFIRM=delete`. Back up first if the tiles may be needed again:

```bash
# Backup all tile data
docker run --rm -v osm_persistent_data:/data \
  -v $(pwd):/backup alpine \
  tar czf /backup/vectormapforge-backup.tar.gz -C /data .

# Restore on new machine
docker run --rm -v osm_persistent_data:/data \
  -v $(pwd):/backup alpine \
  tar xzf /backup/vectormapforge-backup.tar.gz -C /data
```

Stop the containers before both (`docker stop vmf-dashboard vmf-tileserver`), start the mode again
afterwards. Add `--exclude=./pbf --exclude=./sources` after `tar czf ...gz` for a smaller file:
these downloads are fetched again when a region is built.

What to take along to another server, all of it in that volume but `.env`:

| | What | If it is lost |
|---|---|---|
| **Keep** | Tiles you uploaded and have nowhere else (`mbtiles/`) | Gone for good |
| **Keep** | `keys.json`, the access keys | Issue new keys and give them to every app that uses the map |
| Better keep | `mbtiles/`, `db.json`, `tileserver/`: built maps, their list and styles | Can be built again, which takes long |
| Better keep | `attribution.json`, `usage.db`, `.env` | Set the credits and ports again; the statistics start anew |
| Can go | `pbf/`, `sources/`, `*-index.json`, the volume `osm_build_temp` | Downloaded or made again |
| Can go | `admin.json` | The default login comes back; change it at once (see [Admin Login](#admin-login)) |

No password or key is needed to read a backup, so no lost secret can lock you out of it. For the
same reason keep it private.

## API Reference

### Public Endpoints (Port 8050 by default)

All endpoints accessible publicly (or from Tauri app, browser, etc.). With access keys on,
every endpoint but `/health`, `/viewer.html` and `/attribution.js` needs a key (see [Access Keys](#access-keys)):

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/health` | Health check |
| GET | `/data.json` | List all tile sources |
| GET | `/data/{id}.json` | TileJSON metadata |
| GET | `/data/{id}/{z}/{x}/{y}.pbf` | Vector tile (PBF/MVT) |
| GET | `/data/global.json` | TileJSON of all regions together |
| GET | `/data/global/{z}/{x}/{y}.pbf` | Best tile of any region (see Smart Global Tiles) |
| GET | `/styles/{id}/style.json` | Map style JSON (`global` for all regions) |
| GET | `/fonts/{fontstack}/{range}.pbf` | Font glyphs |
| GET | `/sprites/*` | Style sprites |
| GET | `/basemap/*.geojson` | World basemap (oceans, borders, country names; `coverage.geojson`: where regions carry their own sea) |
| GET | `/attribution.js` | Shows the credits on a MapLibre map (see [Attribution](#attribution)) |
| GET | `/viewer.html` | Web map viewer (`/` itself is not served); fits the region's data unless the URL gives a position |

Other `/data/*` requests are passed to tileserver-rs.

**Example:**
```bash
# Get tile
curl http://localhost:8050/data/monaco/14/8529/5974.pbf

# Get style
curl http://localhost:8050/styles/monaco/style.json

# View in browser (macOS: open, Linux: xdg-open, Windows: start)
# macOS:
open "http://localhost:8050/viewer.html?region=monaco&lat=43.7349&lng=7.4208&zoom=15"
# Linux:
xdg-open "http://localhost:8050/viewer.html?region=monaco&lat=43.7349&lng=7.4208&zoom=15"
```

### Admin API (Port 8051 by default, localhost only)

The admin port serves the dashboard at `/` and also answers every public endpoint, without
a key. Every request needs a login session (see [Admin Login](#admin-login)), except
`/login.html`, `/api/health`, `/api/auth/login` and `/api/auth/me`.

Management endpoints (not exposed to public):

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/health` | Dashboard health |
| POST | `/api/auth/login` | Log in (`{"email":"...","password":"..."}`); sets the session cookie |
| POST | `/api/auth/logout` | Log out |
| GET | `/api/auth/me` | Who is logged in (`401` if no one) |
| PUT | `/api/auth/account` | Change email and/or password (`{"currentPassword","email","newPassword"}`) |
| GET | `/api/access` | Access mode (`open` or `keys`) and the keys |
| PUT | `/api/access` | Set the mode (`{"mode":"keys"}`) |
| POST | `/api/access/keys` | New key (`{"name","lifetime":"day\|week\|month\|year\|unlimited","sites":[...],"attribution":"preset id"}`); the answer has the `key`, this once |
| PATCH | `/api/access/keys/{id}` | Change `name`, `enabled`, `sites` or `attribution` (a preset's id, or `null` for everyone's) |
| DELETE | `/api/access/keys/{id}` | Revoke a key (to the trash for 30 days) |
| POST | `/api/access/keys/{id}/restore` | Take a key out of the trash |
| GET | `/api/attribution` | Attribution presets, and which one is for everyone |
| PUT | `/api/attribution` | Set the preset for everyone (`{"everyone":"preset id"}`) |
| POST | `/api/attribution/presets` | New preset (`{"name","position":"top-left","marginX":0,"marginY":0}`) |
| PATCH | `/api/attribution/presets/{id}` | Change a preset |
| DELETE | `/api/attribution/presets/{id}` | Delete a preset that nothing uses |
| GET | `/api/usage` | Usage sums (`?range=24h`, `7d`, `30d` or `1y`; `&offset=540`: minutes ahead of UTC, for where days begin) |
| GET | `/api/config` | Instance settings (`buildDisabled`) |
| GET | `/api/sources` | Available OSM sources |
| GET | `/api/regions` | Regions list with status (`?source=geofabrik`, `bbbike` or `osmfr`) |
| GET | `/api/tiles` | Loaded MBTiles files |
| POST | `/api/refresh-source` | Fetch a source's region list again (`{"source":"geofabrik"}`) |
| POST | `/api/check-updates` | Compare built regions with the source's current MD5 |
| POST | `/api/sizes` | Download size of extracts, map size ratio and free space (`{"items":[{"id":"monaco","source":"geofabrik"}]}`, up to 100) |
| POST | `/api/update` | **Start build job** (`{"regionId":"monaco","source":"geofabrik"}`; desktop only, 403 in server mode; answers at once, progress in `/api/status`) |
| GET | `/api/status` | Current build status |
| POST | `/api/cancel` | Cancel running build |
| POST | `/api/export` | Export MBTiles as ZIP (`{"regionIds":[...]}`) |
| POST | `/api/import` | Import MBTiles from ZIP (`file`) |
| POST | `/api/import-files` | Import `db.json` and `.mbtiles` files (`dbJson`, `mbtiles`) |
| POST | `/api/regenerate-styles` | Regenerate all style JSON files |
| POST | `/api/remove` | Remove region (`{"regionId":"..."}`) |
| GET | `/api/build-cache` | Size of the coastline data kept for builds (`coastlineBytes`) |
| DELETE | `/api/build-cache` | Delete the coastline data (downloaded again on the next build) |

JSON bodies need `Content-Type: application/json`. From the command line, log in first and
keep the cookie:

```bash
curl -c cookie.txt -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"..."}' http://localhost:8051/api/auth/login
curl -b cookie.txt http://localhost:8051/api/tiles
```

**Auto Features:**
- `global.mbtiles` is automatically rebuilt after build/import completes
- `data.json` is dynamically generated from actual MBTiles files (no restart needed)

## Configuration

### Environment Variables

Create a `.env` file in the project root. Only these are read; the rest of the services'
settings are fixed in the compose files.

```bash
# Ports (see Ports below)
PUBLIC_PORT=8050        # Public endpoint (tiles + styles + fonts); may be 127.0.0.1:8050
ADMIN_PORT=8051         # Admin endpoint (dashboard, login required)
ADMIN_BIND=127.0.0.1    # Address the admin port is bound to; 0.0.0.0 opens it to the network

# Run one mode with plain `docker compose` on this machine (see Docker Compose Files)
COMPOSE_FILE=docker-compose.common.yml:docker-compose.desktop.yml

# Server mode: the origin written into style.json/TileJSON URLs. Leave unset normally:
# it is taken from the request (X-Forwarded-Proto/Host behind a TLS proxy).
PUBLIC_URL=https://tiles.example.com

# Desktop mode: which Tilemaker to build (see docs/dependencies.md)
TILEMAKER_VERSION=v3.2.0                                # release tag
TILEMAKER_REPO=https://github.com/VectorMapForge/tilemaker.git # or another fork
TILEMAKER_CONTEXT=./tilemaker                           # or a local checkout instead

# Both modes: another tileserver-rs image. Leave unset normally: the tested one is pinned.
TILESERVER_IMAGE=ghcr.io/vinayakkulkarni/tileserver-rs:2.43.0
```

### Ports

| Port | Default | Bound to | What |
|------|---------|----------|------|
| Public | `8050` | every interface | tiles, styles, fonts, viewer |
| Admin | `8051` | `127.0.0.1` (`ADMIN_BIND`) | dashboard and `/api/*`, login required |

Both are set in `.env`, then the mode is started again (its containers are recreated with the
new ports; data stays):

```bash
PUBLIC_PORT=8052
ADMIN_PORT=8053
```
```bash
make desktop   # or: make server
open http://localhost:8053   # the dashboard on its new port
```

- **Public port on this machine only** (behind a reverse proxy on the same host): give the address
  too, `PUBLIC_PORT=127.0.0.1:8050`.
- **Admin from another computer:** the simplest is to forward it over SSH:
  `ssh -L 8051:localhost:8051 user@your-server` (use the server's `ADMIN_PORT` on the right),
  then open `http://localhost:8051`. To open it instead, set `ADMIN_BIND=0.0.0.0` (or the
  proxy's address) and put it behind HTTPS (a TLS proxy such as Nginx Proxy Manager): it asks
  for a login (see [Admin Login](#admin-login)), but over plain HTTP the password would cross
  the network as it is.
- **Behind a TLS proxy** (Cloudflare Tunnel, Nginx Proxy Manager): point it at the public port;
  set `PUBLIC_URL` only when generated URLs come out as `http://` (see `docker-compose.server.yml`).
- **Inside the containers** the dashboard always listens on 3000 (public) and 3001 (admin); only
  the host side changes. In the compose files, ports are listed in `docker-compose.common.yml`
  only (see below).
- **A second copy on the same Docker** needs more than other ports: container names (`vmf-*`) and
  the data volume (`osm_persistent_data`) are fixed, so a copy started as is takes over the same
  containers and tiles. Desktop and server mode on one machine are therefore one or the other,
  sharing the tiles. To run a separate copy, give it other names as well as other ports: see
  [docs/testing.md](docs/testing.md).

### Tilemaker Setup

VectorMapForge uses [Tilemaker](https://github.com/systemed/tilemaker) (C++) for vector tile generation instead of Planetiler (Java) for lower memory footprint and faster builds.

Desktop mode builds the Tilemaker image by itself from a pinned release tag, so there is
nothing to clone first. `make` takes it from the VectorMapForge mirror, or from upstream if the
mirror is gone, and prints which ([docs/dependencies.md](docs/dependencies.md#mirrors-in-the-vectormapforge-organization)):

```bash
make desktop   # docker compose -f docker-compose.common.yml -f docker-compose.desktop.yml up -d
```

```yaml
# docker-compose.desktop.yml
tilemaker:
  build:
    context: ${TILEMAKER_CONTEXT:-${TILEMAKER_REPO:-https://github.com/VectorMapForge/tilemaker.git}#${TILEMAKER_VERSION:-v3.2.0}}
  image: tilemaker:local-${TILEMAKER_VERSION:-v3.2.0}
```

The image is built only when `tilemaker:local-<version>` is missing; later `up`s reuse it.

**Updating Tilemaker:** set `TILEMAKER_VERSION` in `.env` (or change the default in the compose
file and the fallback in `manager/server.js`), then rebuild:

```bash
make build-tilemaker   # docker compose -f docker-compose.common.yml -f docker-compose.desktop.yml build tilemaker
make desktop
```

**Building a local checkout** (to change Tilemaker itself):

```bash
git clone --branch v3.2.0 https://github.com/VectorMapForge/tilemaker.git   # the pinned tag; the tilemaker/ folder is ignored by git
echo "TILEMAKER_CONTEXT=./tilemaker" >> .env
make build-tilemaker
```

All pinned versions and where they are set: [docs/dependencies.md](docs/dependencies.md).

### Docker Compose Files

What both modes share is written once, in a common file; each mode adds its own file on top.

| File | Contents | Runs on its own? |
|------|----------|------------------|
| `docker-compose.common.yml` | tileserver-rs, the dashboard (image, ports, data volume), shared settings | No |
| `docker-compose.desktop.yml` | Tilemaker, the dashboard's access to Docker for builds, `BUILD_DISABLED=false` | No: with the common file |
| `docker-compose.server.yml` | `BUILD_DISABLED=true`, `PUBLIC_URL` | No: with the common file |

| Mode | Command | Build | Import/Export |
|------|---------|-------|---------------|
| Desktop | `make desktop` = `docker compose -f docker-compose.common.yml -f docker-compose.desktop.yml up -d` | ✅ Yes | ✅ Yes |
| Server | `make server` = `docker compose -f docker-compose.common.yml -f docker-compose.server.yml up -d` | ❌ No | ✅ Yes |

`make` also looks where Tilemaker and tileserver-rs can be had, and uses upstream when the
mirror lacks them; the plain commands use the mirror only
([docs/dependencies.md](docs/dependencies.md#what-happens-when-a-source-is-gone)).

**Always give both files**, to every compose command (`up`, `down`, `logs`, `ps`, ...); the
`make` targets do. A mode can only start that way, so a server never comes up in desktop mode
or half configured:

| You run | What happens |
|---------|--------------|
| `docker compose up -d` (no `-f`) | Error: there is no `compose.yaml` / `docker-compose.yml` to read |
| `docker compose -f docker-compose.common.yml up -d` | Error: "no service selected". The common file's services carry the profile `use-a-mode-file`, which only a mode file clears (`profiles: !reset []`, Docker Compose 2.24+) |
| The common file plus a mode file | That mode starts |

Without `-f`, compose also looks for a `compose.yaml` in the parent folders; keep the project
outside other compose projects' folders.

To see what a mode really runs, merged: `make config-desktop` or `make config-server`.

When adding to the files:
- Settings for both modes go in the common file; settings for one mode in its file.
- `environment` and `volumes` are merged (a later file wins for the same variable or container
  path), and `command` is replaced; but `ports` are added up, so ports stay in the common file
  only.
- A new service in the common file needs the profile line, and each mode file that runs it
  `profiles: !reset []`.

**Shortcut on one machine:** `.env` may name the files, so plain `docker compose` uses that
mode there (`.env` is not committed, so each machine keeps its own):

```bash
COMPOSE_FILE=docker-compose.common.yml:docker-compose.desktop.yml   # ';' instead of ':' on Windows
```

**Ports** are the same in both modes (set once, in the common file): see [Ports](#ports).

**Moving from the earlier layout** (each mode in one file, started with
`-f docker-compose.server.yml` alone): run `make server` (or `make desktop`). The containers keep
their names and the data volume its name, so the new command takes them over; nothing is lost.

## Troubleshooting

### Build fails with "out of memory"
Increase Docker memory limit (Desktop → Settings → Resources) or use smaller regions.

### "No such file or directory: /data/mbtiles/..."
The region hasn't been built yet. Check dashboard at `http://localhost:8051` and build the region first.

### Port already in use
```bash
# Change ports in .env (see Configuration > Ports)
echo "PUBLIC_PORT=8052" >> .env
echo "ADMIN_PORT=8053" >> .env
make desktop   # or: make server
```

### View tiles in map
```bash
# Built-in viewer
# macOS:
open http://localhost:8050/viewer.html
# Linux:
xdg-open http://localhost:8050/viewer.html

# Or use MapLibre with specific coordinates (Monaco example)
# macOS:
open "http://localhost:8050/viewer.html?region=monaco&lat=43.7349&lng=7.4208&zoom=15"
# Linux:
xdg-open "http://localhost:8050/viewer.html?region=monaco&lat=43.7349&lng=7.4208&zoom=15"
```

## Tested Environment

This configuration has been tested on:

- **macOS** (x64) - Primary development and testing platform

Other platforms (Linux, Windows, ARM64) should work but have not been explicitly tested. Please report any issues you encounter on different environments.

## Data Attribution

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL), from
whichever source it is downloaded (Geofabrik, BBBike, OpenStreetMap France); the sea is made from
OSM coastlines by [osmdata.openstreetmap.de](https://osmdata.openstreetmap.de/). Show this
attribution wherever the map is shown.

World basemap: [Natural Earth](https://www.naturalearthdata.com/) (public domain, no attribution
required)

Tile schema and map design: [© OpenMapTiles](https://openmaptiles.org/) (CC-BY 4.0). Its licence
asks for this credit, with the link, on the map beside OpenStreetMap's: see
[Attribution](#attribution).

## Third Party Licenses

This project uses open source components:

- **Tilemaker** (built in desktop mode): WTFPL
- **tileserver-rs**: MIT License
- **OpenMapTiles schema** and **OSM Bright style**: BSD-3-Clause (code), CC-BY 4.0 (design)
- **Noto Sans fonts**: SIL Open Font License 1.1
- **MapLibre GL JS** (viewer and Usage page, loaded from unpkg.com): BSD-3-Clause
- **Natural Earth** (world basemap): public domain

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for full details.

## License

MIT © [ppugend](https://github.com/ppugend)

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/B0B21CR05U)
