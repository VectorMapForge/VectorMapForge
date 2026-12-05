# Dependencies and versions

Every dependency is pinned to an exact release, so every install, on any machine, runs the same
code. Checked against each project's latest release on 2026-12-01.

| Dependency | Pinned | Where | Source |
|---|---|---|---|
| tileserver-rs | `2.41.5` (2026-11-26) | `image:` and `TILESERVER_IMAGE` in `docker-compose.common.yml`; `scripts/resolve-sources.sh` | [releases](https://github.com/vinayakkulkarni/tileserver-rs/releases), image `ghcr.io/vinayakkulkarni/tileserver-rs` (tags have no `v`), used from the copy `ghcr.io/vectormapforge/tileserver-rs` |
| Bun | `1.4.5` (2026-11-19), Alpine image | `image:` of `dashboard` in `docker-compose.common.yml` | [releases](https://github.com/oven-sh/bun/releases), image `oven/bun:1.4.5-alpine` |
| Tilemaker | `v3.2.0` (2026-08-29) | `TILEMAKER_VERSION` default in `docker-compose.desktop.yml`; fallback in `manager/server.js` (`TILEMAKER_IMAGE`) | [systemed/tilemaker releases](https://github.com/systemed/tilemaker/releases), built from the [mirror](https://github.com/VectorMapForge/tilemaker) |
| OSM Bright style | `v1.11` (2024-05-06) | `OSM_BRIGHT_VERSION` in `manager/server.js` | [openmaptiles/osm-bright-gl-style](https://github.com/openmaptiles/osm-bright-gl-style/releases), fetched from the [mirror](https://github.com/VectorMapForge/osm-bright-gl-style) first |
| Noto Sans fonts | `v2.0` (2017-12-14, still the latest) | font URL in `manager/server.js` | [openmaptiles/fonts](https://github.com/openmaptiles/fonts/releases), fetched from the [mirror](https://github.com/VectorMapForge/fonts) first |
| express | `5.3.0` | `manager/package.json`, `manager/bun.lock` | npm |
| multer | `2.5.0` | same | npm |
| http-proxy-middleware | `4.2.2` | same | npm |
| adm-zip | `0.6.1` | same | npm |
| Natural Earth | `v5.1.2` (1:50m) | `NE_VERSION` in `scripts/build-basemap.py`; output kept in `manager/public/basemap/` | [nvkelso/natural-earth-vector](https://github.com/nvkelso/natural-earth-vector/releases), public domain |
| Water polygons | latest (updated daily) | `COASTLINE_URL` in `manager/server.js` | [osmdata.openstreetmap.de](https://osmdata.openstreetmap.de/data/water-polygons.html), `water-polygons-split-4326.zip`, ODbL |

`package.json` names exact versions (no `^`), and `bun.lock` records the whole tree, so
`bun install` at container start installs the same packages every time.

## Mirrors in the VectorMapForge organization

Everything this project fetches from GitHub is kept in the
[VectorMapForge](https://github.com/VectorMapForge) organization as well, so an install keeps
working when either side disappears: each is taken from the mirror first and from upstream when
the mirror does not have it. Each source is also pinned to its content (a commit, a digest or a
SHA-256), so whichever side it comes from, it is what was tested; a source that differs, such as
a moved tag, is skipped.

| Dependency | Mirror (first) | Upstream (fallback) | Pinned to | Who picks the source |
|---|---|---|---|---|
| Tilemaker `v3.2.0` (desktop) | [VectorMapForge/tilemaker](https://github.com/VectorMapForge/tilemaker) | [systemed/tilemaker](https://github.com/systemed/tilemaker) | commit `c7d1dbf` | `scripts/resolve-sources.sh`, via `make` |
| tileserver-rs `2.41.5` | `ghcr.io/vectormapforge/tileserver-rs` | `ghcr.io/vinayakkulkarni/tileserver-rs` | digest `sha256:aa2e3353…` | `scripts/resolve-sources.sh`, via `make` |
| OSM Bright style `v1.11` | [VectorMapForge/osm-bright-gl-style](https://github.com/VectorMapForge/osm-bright-gl-style) | [openmaptiles/osm-bright-gl-style](https://github.com/openmaptiles/osm-bright-gl-style) | SHA-256 of `style.json` | `manager/server.js`, on first start |
| Noto Sans fonts `v2.0` | [VectorMapForge/fonts](https://github.com/VectorMapForge/fonts) (release file) | [openmaptiles/fonts](https://github.com/openmaptiles/fonts) | SHA-256 of `noto-sans.zip` | `manager/server.js`, on first start |

The tileserver-rs source is kept too, at
[VectorMapForge/tileserver-rs](https://github.com/VectorMapForge/tileserver-rs), in case the
image must ever be rebuilt; building it needs MapLibre Native and takes hours, so the image
itself is what is used.

### What happens when a source is gone

| Situation | Result |
|---|---|
| Mirror deleted, or its tag moved | `make` and the dashboard use upstream; the log says so |
| Upstream deleted | Nothing changes: the mirror is the default |
| Both gone, already installed | Still runs: the Tilemaker and tileserver-rs images are on the machine (checked first, nothing fetched), and the style and fonts are in the data volume |
| Both gone, new install | Fails with a message naming each source tried. Keep the images (`docker save`) and a data volume backup (README, Backup & Restore) for this case |
| `docker compose` run directly, without `make` | Uses the mirror only (the defaults in the compose files), still pinned to the same digest |
| A value set in `.env` (`TILEMAKER_REPO`, `TILEMAKER_VERSION`, `TILEMAKER_CONTEXT`, `TILESERVER_IMAGE`) | Used as it is, unchecked, and logged |

### Where the log says what was used

- `make desktop` / `make server` (and `build-tilemaker`, `config-*`) print a `[sources]` line
  for tileserver-rs and Tilemaker before starting: which source, or that the image is already on
  the machine and nothing is fetched.
- The dashboard log (`docker logs vmf-dashboard`) has `[sources]` lines at every start: the
  tileserver-rs image, the source the Tilemaker image was built from (recorded in the image as
  the label `org.vectormapforge.source`), and for the style and fonts the URL they were fetched
  from, or that they were already in the data volume.

### Keeping the mirrors

A fork copies the repository, branches and tags, but not release files, and GitHub's
"Sync fork" button updates branches only. So:

- `noto-sans.zip` was uploaded by hand to the `v2.0` release of `VectorMapForge/fonts`.
- The tileserver-rs image was copied, not built, so it has the same digest as upstream
  (amd64 and arm64):

  ```bash
  docker login ghcr.io -u <user>    # a classic token with write:packages
  docker buildx imagetools create \
    --tag ghcr.io/vectormapforge/tileserver-rs:2.41.5 \
    ghcr.io/vinayakkulkarni/tileserver-rs:2.41.5
  ```

  A new package in the organization is private: make it public in its package settings (the
  organization must allow public packages), or a server without a login cannot pull it.

**Moving to a new upstream release:** bring it into the mirror first, then move the pin, and
record the new commit, digest or checksum next to it:

```bash
# Tilemaker: push the tag, then set TILEMAKER_DEFAULT_COMMIT in scripts/resolve-sources.sh
git clone --bare https://github.com/VectorMapForge/tilemaker.git && cd tilemaker.git
git fetch https://github.com/systemed/tilemaker.git 'refs/tags/v3.3.0:refs/tags/v3.3.0'
git push origin v3.3.0
git rev-parse 'v3.3.0^{commit}'

# tileserver-rs: copy the image as above, then use its digest in both compose defaults and in
# TILESERVER_DIGEST in scripts/resolve-sources.sh
docker buildx imagetools inspect ghcr.io/vectormapforge/tileserver-rs:2.42.0 | grep -m1 Digest

# Style or fonts: push the tag (and for fonts upload the release file), then add the SHA-256
# to STYLE_JSON_SHA256 / FONTS_ZIP_SHA256 in manager/server.js
```

To build Tilemaker from the upstream project or another fork instead, set it in `.env`:

```bash
TILEMAKER_REPO=https://github.com/systemed/tilemaker.git
TILEMAKER_VERSION=v3.2.0
```

`TILEMAKER_CONTEXT` replaces the whole address, for a local checkout (`./tilemaker`, ignored by
git) when changing Tilemaker itself.

The image is named after the version (`tilemaker:local-v3.2.0`): the dashboard starts that
image for builds (`TILEMAKER_IMAGE`, set from `TILEMAKER_VERSION` in the desktop compose file),
and a new version gets a new image instead of replacing the old one.

## Data that is not code

These are not mirrored, for different reasons:

- **Natural Earth (world basemap).** The output files are in this repository
  (`manager/public/basemap/`, 1.4 MB): that is the kept copy, and nothing is fetched at run
  time. GitHub is needed only to make them again with `python3 scripts/build-basemap.py`, for
  example for a new `NE_VERSION`. The script keeps only what the style uses and rounds
  coordinates to 3 decimals (about 100 m, finer than 1:50m).
- **Water polygons (the sea).** Made again every day from OSM, as the OSM extracts are, so
  there is no version to pin. Desktop mode fetches them on the first build into
  `sources/coastline` and keeps them; if the site cannot be reached, a build goes on without
  the sea (`[sources] coastline: not available`), and the next build tries again. Tilemaker's
  config reads them as `coastline/water_polygons.shp`, relative to its working directory, so
  the build runs Tilemaker with `-w /data/sources`. The 24 MB simplified file is not an
  option: it is for zoom 9 and below and in another projection (3857).
- **OSM extracts** (Geofabrik, BBBike, OpenStreetMap France) are the data being built: always
  the latest, compared by MD5 for updates.

The other shapefiles in Tilemaker's config (Natural Earth 10m urban areas, ice shelves,
glaciers, for zoom 0–9) are not provided; Tilemaker logs "Unable to open" for them and builds
without them.

### OpenStreetMap France extracts

`download.openstreetmap.fr/extracts/` has no index file, so the region list is made by reading
its directory listings (about 1,200 regions, 20 seconds, then cached like the other lists). Its
extracts differ from Geofabrik's in two ways the build allows for, for this source only:

- **No bounding box in the PBF header.** Tilemaker reads shapefiles (the sea) only with one,
  and fails with "Can't read shapefiles unless a bounding box is provided". The box is taken
  from the region's `.poly` file (`polygons/<path>.poly`) and given as `--bbox`.
- **Ways cut at the boundary keep nodes outside it.** Tilemaker stops at "Could not find node
  with id"; `--skip-integrity` lets it go on.

Updates compare `<name>.osm.pbf.md5`, which it publishes next to each extract.

## Updating a dependency

1. Look up the latest release (links above) and read its release notes for breaking changes.
2. Bring the release into its mirror and change the pin where the table says, with its commit,
   digest or checksum (see "Moving to a new upstream release" above). For Tilemaker,
   `TILEMAKER_VERSION` in `.env` is enough on one machine; change the compose default, the
   `server.js` fallback and `scripts/resolve-sources.sh` to update everyone.
3. For npm packages, change `manager/package.json`, then refresh the lockfile with the pinned
   Bun, from the `manager` folder:
   ```bash
   docker run --rm -v "$PWD":/app -w /app oven/bun:1.4.5-alpine bun install
   ```
   (This also writes `node_modules`, which git ignores.)
4. Test as in [testing.md](testing.md), without touching the real data volume.
5. Update this file.

The style and fonts are fetched only when they are not in the data volume yet, so a new
`OSM_BRIGHT_VERSION` reaches an existing install only after its style is removed, the mode
restarted, and the region styles made again:

```bash
docker exec vmf-dashboard rm -rf /data/tileserver/styles/osm-bright
make server          # or: make desktop; the start fetches the style again
curl -b cookie.txt -X POST http://localhost:8051/api/regenerate-styles   # region styles (log in first, see README)
```

## Changes made for the 2026-12 versions

- **http-proxy-middleware 2 → 4.** Since v3, a mount path given to `app.use()` is stripped
  before proxying, so `app.use('/data', proxy)` would send tileserver-rs `/x` instead of
  `/data/x`. The proxy is now mounted at the root with `pathFilter: '/data'`.
- **express 4 → 5.** `req.body` is `undefined`, not `{}`, when a request has no JSON body; the
  four handlers that read it allow for that (`req.body ?? {}`, or `req.body?.source` in
  `/api/refresh-source`). The `:name.ext` route patterns
  (`/data/:id.json`, `/fonts/:fontstack/:range.pbf`, ...) work unchanged.
- **multer 1 → 2, adm-zip 0.5 → 0.6.** No code changes: the APIs used (`multer({ dest })`,
  `.single()`, `.fields()`, `new AdmZip()`) are the same.
- **tileserver-rs `latest` → `2.41.5`.** The image still takes a path argument
  (`./tileserver-rs /data`), so the command is unchanged.
- **Server mode installs `curl` at start.** The style and fonts are fetched with `curl` on first
  start, and the Bun Alpine image has no `curl` (neither 1.1 nor 1.4). The server command lost
  its `apk add` on 2026-03-30 (commit `d76b2e4`), so a server set up after that, on an empty
  volume, had no style (`/styles/*/style.json` answered 404); one set up before kept the style
  already in its volume.
- **`npm start`** runs `bun server.js`: the server uses `bun:sqlite` and does not run on Node.
