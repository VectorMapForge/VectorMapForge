# Maintaining VectorMapForge

For whoever looks after the project and the [VectorMapForge](https://github.com/VectorMapForge)
organization's mirrors (or runs mirrors of their own). Using VectorMapForge needs none of this:
see the [README](../README.md) and [dependencies.md](dependencies.md).

## Keeping the mirrors

A fork copies the repository, branches and tags, but not release files, and GitHub's
"Sync fork" button updates branches only. So:

- `noto-sans.zip` was uploaded by hand to the `v2.0` release of `VectorMapForge/fonts`.
- The tileserver-rs image is copied, not built, so it has the same digest as upstream (amd64 and
  arm64). The workflow `.github/workflows/mirror-tileserver.yml` does it on GitHub whenever the
  pin in `scripts/resolve-sources.sh` changes on `develop` or `main`, with the workflow's own
  token: no personal token is needed. Until it has run, `make` uses upstream.

  One-time setup, by an owner of the organization: in the package's settings
  (organization > Packages > `tileserver-rs` > Package settings > Manage Actions access), add the
  repository `VectorMapForge` with the role **Write**. Without it the workflow fails with
  `permission_denied`.

  By hand, if the workflow cannot be used:

  ```bash
  docker login ghcr.io -u <user>    # a classic token with write:packages
  sh scripts/mirror-tileserver.sh
  ```

  A new package in the organization is private: make it public in its package settings (the
  organization must allow public packages), or a server without a login cannot pull it.

## Moving to a new upstream release

Bring it into the mirror first, then move the pin, and record the new commit, digest or
checksum next to it:

```bash
# Tilemaker: push the tag, then set TILEMAKER_DEFAULT_COMMIT in scripts/resolve-sources.sh
git clone --bare https://github.com/VectorMapForge/tilemaker.git && cd tilemaker.git
git fetch https://github.com/systemed/tilemaker.git 'refs/tags/v3.3.0:refs/tags/v3.3.0'
git push origin v3.3.0
git rev-parse 'v3.3.0^{commit}'

# tileserver-rs: look up the digest upstream, then set version and digest in both compose
# defaults and in scripts/resolve-sources.sh; pushing that makes the workflow copy the image
docker buildx imagetools inspect ghcr.io/vinayakkulkarni/tileserver-rs:2.44.0 | grep -m1 Digest

# Style or fonts: push the tag (and for fonts upload the release file), then add the SHA-256
# to STYLE_JSON_SHA256 / FONTS_ZIP_SHA256 in manager/server.js
```

## Updating a dependency

1. Look up the latest release (links in [dependencies.md](dependencies.md)) and read its release notes for breaking changes.
2. Bring the release into its mirror and change the pin where the table says, with its commit,
   digest or checksum (see "Moving to a new upstream release" above). For Tilemaker,
   `TILEMAKER_VERSION` in `.env` is enough on one machine; change the compose default, the
   `server.js` fallback and `scripts/resolve-sources.sh` to update everyone.
3. For npm packages, change `manager/package.json`, then refresh the lockfile with the pinned
   Bun, from the `manager` folder:
   ```bash
   docker run --rm -v "$PWD":/app -w /app oven/bun:1.5.0-alpine bun install
   ```
   (This also writes `node_modules`, which git ignores.)
4. Test as in [testing.md](testing.md), without touching the real data volume.
5. Update [dependencies.md](dependencies.md) (the table), `THIRD_PARTY_NOTICES.md` and this file.
   When the dashboard looks different, make the pictures in `images/` again.

The style and fonts are fetched only when they are not in the data volume yet, so a new
`OSM_BRIGHT_VERSION` reaches an existing install only after its style is removed, the mode
restarted, and the region styles made again:

```bash
docker exec vmf-dashboard rm -rf /data/tileserver/styles/osm-bright
make server          # or: make desktop; the start fetches the style again
curl -b cookie.txt -X POST http://localhost:8051/api/regenerate-styles   # region styles (log in first, see README)
```

## Notes from earlier updates

### 2026-12-30 versions

- **tileserver-rs 2.41.5 → 2.43.0, Bun 1.4.5 → 1.5.0.** No changes needed here.
- **adm-zip 0.6 → 0.7.** Security fixes for reading damaged or hostile archives (import). No code
  changes.
- **MapLibre GL JS 4.7.1 → 5.24.2** (`manager/public/viewer.html`; `usage.html` names it too). Not 6: it is published as
  ES modules only and no longer takes images from `styleimagemissing`, which the viewer uses.
- **Access keys** are kept as hashes and have an end, a unique name and a trash. An older
  `keys.json` is changed over at the first start: its keys go on working, without an end, and
  repeated names get a number. There is no way back: an older version does not know the hashes,
  so after a rollback the keys have to be made again.
- **Usage** adds `usage.db` to the data volume, made at the first start. An older version ignores
  it, and deleting it (with the dashboard stopped) only starts the statistics again.
- **Attribution** adds `attribution.json` to the data volume, made with the first change. The viewer
  hid every credit before; it now shows them. An older version ignores the file.
- **The dashboard runs with `exec`**, so `docker stop` reaches it: it writes the last sums and ends
  at once instead of being killed after 10 seconds.

### 2026-12 versions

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
