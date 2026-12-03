# VectorMapForge

Self-hosted OpenStreetMap vector tile server with ultra-low memory footprint. Runs on a $5/month VPS or your laptop.

## Screenshots

| Server Dashboard | Forge (Build Manager) | Map Viewer |
|:---:|:---:|:---:|
| ![Server](images/screenshot_010.png) | ![Forge](images/screenshot_020.png) | ![Map](images/screenshot_030.png) |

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
| Express | Bun + Express | ~25MB | Unified gateway: TileJSON and vector tiles straight from MBTiles, styles, fonts, API |
| tileserver-rs | Rust | ~25MB | Answers the `/data/*` requests Express does not serve itself (internal) |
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
| **Memory (Serve)** | ~55MB (Bun + Rust) | 400MB+ (Node.js + JVM always running) |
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

# 3. Build tiles (Search "monaco" → Download/Build)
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
# Export from desktop
curl -X POST http://localhost:8051/api/export \
  -H 'Content-Type: application/json' \
  -d '{"regionIds":["monaco"]}' --output export.zip

# Import to server (via SSH tunnel)
ssh -L 8051:localhost:8051 user@your-server
curl -X POST http://localhost:8051/api/import -F "file=@export.zip"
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

## Data Management

### Understanding Storage

VectorMapForge uses **Docker named volumes** (not bind mounts):

| Volume | Purpose | Persist? |
|--------|---------|----------|
| `osm_persistent_data` | MBTiles, `db.json`, source lists, the coastline data for builds (`sources/coastline`, 1.2 GB, desktop only), styles and fonts; a region's PBF only while it builds | ✅ Yes |
| `osm_build_temp` | Tilemaker's working files during a build (desktop mode only) | Kept, but safe to delete |

**Why volumes?**
- Tilemaker (build) and tileserver (serve) share the same data space
- No host directory pollution (no `./data` in git status)
- Better performance than bind mounts

### Export / Import Workflow

Use the dashboard UI or automate with API:

```bash
# Export from desktop
curl -X POST http://localhost:8051/api/export \
  -H 'Content-Type: application/json' \
  -d '{"regionIds":["monaco","liechtenstein"]}' \
  --output my-tiles.zip

# Import on server (via SSH tunnel)
curl -X POST http://localhost:8051/api/import \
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

## API Reference

### Public Endpoints (Port 8050 by default)

All endpoints accessible publicly (or from Tauri app, browser, etc.):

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

The admin port serves the dashboard at `/` and also answers every public endpoint.

Management endpoints (not exposed to public):

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/health` | Dashboard health |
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

JSON bodies need `Content-Type: application/json`.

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
ADMIN_PORT=8051         # Admin endpoint (always bound to 127.0.0.1)

# Run one mode with plain `docker compose` on this machine (see Docker Compose Files)
COMPOSE_FILE=docker-compose.common.yml:docker-compose.desktop.yml

# Server mode: the origin written into style.json/TileJSON URLs. Leave unset normally:
# it is taken from the request (X-Forwarded-Proto/Host behind a TLS proxy).
PUBLIC_URL=https://tiles.example.com

# Desktop mode: which Tilemaker to build (see docs/dependencies.md)
TILEMAKER_VERSION=v3.2.0                                # release tag
TILEMAKER_REPO=https://github.com/VectorMapForge/tilemaker.git # or another fork
TILEMAKER_CONTEXT=./tilemaker                           # or a local checkout instead
```

### Ports

| Port | Default | Bound to | What |
|------|---------|----------|------|
| Public | `8050` | every interface | tiles, styles, fonts, viewer |
| Admin | `8051` | `127.0.0.1` only | dashboard and `/api/*`, no login |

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
- **Admin from another computer:** do not open the admin port to the network (it has no login);
  forward it over SSH instead: `ssh -L 8051:localhost:8051 user@your-server` (use the server's
  `ADMIN_PORT` on the right), then open `http://localhost:8051`.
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

All pinned versions, where they are set, and how to update them: [docs/dependencies.md](docs/dependencies.md).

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

Tile schema based on [OpenMapTiles](https://openmaptiles.org/)

## Third Party Licenses

This project uses open source components:

- **Tilemaker** (built in desktop mode): WTFPL
- **tileserver-rs**: MIT License
- **OpenMapTiles schema**: BSD-3-Clause
- **Natural Earth** (world basemap): public domain

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for full details.

## License

MIT © [ppugend](https://github.com/ppugend)

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/B0B21CR05U)
