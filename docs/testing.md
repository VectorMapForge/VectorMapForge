# Testing a change without touching your data

The compose files fix the names of the containers (`vmf-*`) and of the data volume
(`osm_persistent_data`), so `make desktop` on a machine that already runs VectorMapForge uses the
same tiles. To try a change safely, run a copy under other names: a third file on top of the
common file and the mode file.

## 1. A copy of the working tree, outside the project folder

```bash
mkdir -p ~/vmf-test
rsync -a --exclude .git --exclude tilemaker/ --exclude node_modules --exclude .env ./ ~/vmf-test/
cd ~/vmf-test
```

## 2. Test-only names and ports

`check.override.yml` in the copy:

```yaml
name: vmf-test
services:
  tileserver:
    container_name: vmftest-tileserver
  tilemaker:
    container_name: vmftest-tilemaker
    image: tilemaker:vmftest
  dashboard:
    container_name: vmftest-dashboard
    environment:
      - TILEMAKER_IMAGE=tilemaker:vmftest
    ports: !override
      - "18050:3000"
      - "127.0.0.1:18051:3001"
volumes:
  osm_persistent_data:
    name: vmftest_data
  osm_build_temp:
    name: vmftest_temp
```

(For server mode, leave out `tilemaker` and `osm_build_temp`.)

```bash
docker compose -f docker-compose.common.yml -f docker-compose.desktop.yml -f check.override.yml up -d --build
```

Build in the test dashboard is safe: the dashboard gives Tilemaker the volumes mounted in its
own container (`vmftest_data`, `vmftest_temp`), not the default names. Its log says which
(`[build] Tilemaker: ..., volumes ...`).

## 3. Checks

```bash
P=http://127.0.0.1:18050; A=http://127.0.0.1:18051
curl -s -o /dev/null -w '%{http_code}\n' $P/health                     # 200
curl -s -o /dev/null -w '%{http_code}\n' $P/styles/global/style.json   # 200 once the style is fetched
curl -s -o /dev/null -w '%{http_code}\n' "$P/fonts/Noto%20Sans%20Regular/0-255.pbf"
curl -s -o /dev/null -w '%{http_code}\n' $A/api/config               # 401: login first

# The default login, then the account change it requires (the test volume has its own login)
C=cookie.txt
curl -s -c $C -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"changeme"}' $A/api/auth/login   # {"ok":true,"mustChange":true}
curl -s -b $C -X PUT -H 'Content-Type: application/json' \
  -d '{"currentPassword":"changeme","email":"test@example.com","newPassword":"test-pass-1"}' $A/api/auth/account
curl -s -b $C $A/api/config                                             # {"buildDisabled":false}

# Tiles for Monaco with the test Tilemaker image, then import, serve, export, import again
mkdir -p tiletest && cd tiletest
curl -sL -o monaco.osm.pbf https://download.geofabrik.de/europe/monaco-latest.osm.pbf
docker run --rm --entrypoint /usr/src/app/tilemaker -v "$PWD":/w tilemaker:vmftest \
  --input=/w/monaco.osm.pbf --output=/w/monaco.mbtiles \
  --config=/usr/src/app/resources/config-openmaptiles.json \
  --process=/usr/src/app/resources/process-openmaptiles.lua --fast
printf '{"regions":{"monaco":{"sourceId":"geofabrik"}}}' > db.json
curl -s -b $C -X POST $A/api/import-files -F dbJson=@db.json -F mbtiles=@monaco.mbtiles
curl -s -o /dev/null -w '%{http_code}\n' $P/data/monaco/14/8529/5974.pbf   # 200
curl -s -b $C -X POST $A/api/export -H 'Content-Type: application/json' \
  -d '{"regionIds":["monaco"]}' -o export.zip
curl -s -b $C -X POST $A/api/import -F file=@export.zip                   # {"ok":true,...}

# Access keys: a key limited to one site, then keys only
K=$(curl -s -b $C -H 'Content-Type: application/json' \
  -d '{"name":"test","sites":["https://maps.example.com"]}' $A/api/access/keys | sed 's/.*"key":"\([^"]*\)".*/\1/')
curl -s -b $C -X PUT -H 'Content-Type: application/json' -d '{"mode":"keys"}' $A/api/access
curl -s -o /dev/null -w '%{http_code}\n' $P/data/monaco.json                      # 401
curl -s -o /dev/null -w '%{http_code}\n' "$P/data/monaco.json?key=$K"             # 403: no allowed origin
curl -s -o /dev/null -w '%{http_code}\n' -H 'Origin: https://maps.example.com' "$P/data/monaco.json?key=$K"   # 200

# /data requests Express does not serve reach tileserver-rs with their full path
curl -s -o /dev/null $P/data/no-such-source/style
docker logs vmftest-tileserver 2>&1 | grep no-such-source                 # GET /data/no-such-source/style
```

## 4. Clean up

```bash
docker compose -f docker-compose.common.yml -f docker-compose.desktop.yml -f check.override.yml down -v   # test volumes only
docker rmi tilemaker:vmftest
```

## The compose files on their own

```bash
docker compose up -d                                   # error: no configuration file
docker compose -f docker-compose.common.yml up -d      # error: no service selected
```

## Last run

2026-12-01, macOS (amd64), Docker 28.3.2, with the versions in
[dependencies.md](dependencies.md):

- Desktop mode: `up --build` 315 s (Tilemaker v3.2.0 built from GitHub). Dashboard on Bun 1.4.5;
  style v1.11 and fonts fetched; every public and admin endpoint answered; requests without a
  JSON body handled (`/api/refresh-source` 200, `/api/remove` 400 "regionId required").
- Tilemaker v3.2.0 built Monaco in 16 s; import, `/data/monaco/14/8529/5974.pbf` (103 KB),
  `/data/global/...`, `/styles/monaco/style.json`, export (257 KB zip) and re-import all
  answered 200. The proxy passed `/data/no-such-source/style` to tileserver-rs whole.
- Server mode: style and fonts fetched (with `curl` now installed at start), `/api/config` gave
  `{"buildDisabled":true}`, and `/api/update` answered 403 "Build is disabled on this instance."
- After splitting into `docker-compose.common.yml` plus a mode file: each mode's merged config
  (`docker compose config`) was the same as the earlier single file's, but for the profile.
  `docker compose up -d` stopped with "no configuration file provided", and
  `-f docker-compose.common.yml` alone with "no service selected". Server mode served the style
  and `{"buildDisabled":true}`; desktop mode, with `PUBLIC_PORT=18070` and `ADMIN_PORT=18071` in
  `.env`, answered on those ports (admin on 127.0.0.1 only), with the Docker CLI and socket in
  the dashboard and `{"buildDisabled":false}`.
