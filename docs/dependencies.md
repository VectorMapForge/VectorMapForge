# Dependencies and versions

Every dependency is pinned to an exact release, so every install, on any machine, runs the same
code. Checked against each project's latest release on 2026-12-01.

| Dependency | Pinned | Where | Source |
|---|---|---|---|
| tileserver-rs | `2.41.5` (2026-11-26) | `image:` in `docker-compose.common.yml` | [releases](https://github.com/vinayakkulkarni/tileserver-rs/releases), image `ghcr.io/vinayakkulkarni/tileserver-rs` (tags have no `v`) |
| Bun | `1.4.5` (2026-11-19), Alpine image | `image:` of `dashboard` in `docker-compose.common.yml` | [releases](https://github.com/oven-sh/bun/releases), image `oven/bun:1.4.5-alpine` |
| Tilemaker | `v3.2.0` (2026-08-29) | `TILEMAKER_VERSION` default in `docker-compose.desktop.yml`; fallback in `manager/server.js` (`TILEMAKER_IMAGE`) | [systemed/tilemaker releases](https://github.com/systemed/tilemaker/releases) |
| OSM Bright style | `v1.11` (2024-05-06) | `OSM_BRIGHT_VERSION` in `manager/server.js` | [openmaptiles/osm-bright-gl-style](https://github.com/openmaptiles/osm-bright-gl-style/releases) |
| Noto Sans fonts | `v2.0` (2017-12-14, still the latest) | font URL in `manager/server.js` | [openmaptiles/fonts](https://github.com/openmaptiles/fonts/releases) |
| express | `5.3.0` | `manager/package.json`, `manager/bun.lock` | npm |
| multer | `2.5.0` | same | npm |
| http-proxy-middleware | `4.2.2` | same | npm |
| adm-zip | `0.6.1` | same | npm |

`package.json` names exact versions (no `^`), and `bun.lock` records the whole tree, so
`bun install` at container start installs the same packages every time.

## Tilemaker: which repository

The default is the upstream project, `https://github.com/systemed/tilemaker.git`. The
`ppugend/tilemaker` fork has no changes of its own (its `v3.1.0` and `master` are upstream's
`v3.1.0`, commit `bf89810`) and has no `v3.2.0` tag. To build from the fork, bring it up to the
upstream tag first, then set it in `.env`:

```bash
TILEMAKER_REPO=https://github.com/ppugend/tilemaker.git
TILEMAKER_VERSION=v3.2.0
```

`TILEMAKER_CONTEXT` replaces the whole address, for a local checkout (`./tilemaker`, ignored by
git) when changing Tilemaker itself.

The image is named after the version (`tilemaker:local-v3.2.0`): the dashboard starts that
image for builds (`TILEMAKER_IMAGE`, set from `TILEMAKER_VERSION` in the desktop compose file),
and a new version gets a new image instead of replacing the old one.

## Updating a dependency

1. Look up the latest release (links above) and read its release notes for breaking changes.
2. Change the pin where the table says. For Tilemaker, `TILEMAKER_VERSION` in `.env` is enough
   on one machine; change the compose default and the `server.js` fallback to update everyone.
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
curl -X POST http://localhost:8051/api/regenerate-styles   # region styles from the new one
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
