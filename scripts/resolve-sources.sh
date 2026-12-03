#!/bin/sh
# Picks where Docker gets Tilemaker (desktop mode) and the tileserver-rs image: the mirror in
# the VectorMapForge organization first, the upstream project if the mirror is gone. Prints
# each choice, then runs the given command with it. The make targets use it:
#
#   sh scripts/resolve-sources.sh desktop docker compose -f ... up -d
#
# A value set in the environment or in .env is used as it is and not checked. Without this
# script, `docker compose` uses the mirror defaults written in the compose files.
# See docs/dependencies.md.
set -eu

# Pinned sources. Keep them in step with the defaults in the compose files.
TILESERVER_DIGEST=sha256:aa2e33530242f5a5c18b34a15dcfc9537b6330ba9ad1606f68a496203b129251
TILESERVER_IMAGES="ghcr.io/vectormapforge/tileserver-rs:2.41.5@$TILESERVER_DIGEST ghcr.io/vinayakkulkarni/tileserver-rs:2.41.5@$TILESERVER_DIGEST"
TILEMAKER_DEFAULT_VERSION=v3.2.0
TILEMAKER_DEFAULT_COMMIT=c7d1dbfaf87baa9e0bc9b2e984e0dae90dcf00c5   # what v3.2.0 points to
TILEMAKER_REPOS="https://github.com/VectorMapForge/tilemaker.git https://github.com/systemed/tilemaker.git"

mode=${1:-}
case "$mode" in
  desktop|server) shift ;;
  *) echo "usage: $0 desktop|server command..." >&2; exit 2 ;;
esac

log()  { echo "[sources] $*" >&2; }

# Runs a command with a time limit where `timeout` exists (not on stock macOS).
limited() {
  if command -v timeout >/dev/null 2>&1; then timeout 30 "$@"; else "$@"; fi
}

# The value of a variable from the environment, else from .env (as compose reads it: an
# unquoted value ends at " #"). Empty when neither sets it.
setting() {
  eval "env_value=\${$1-}"
  if [ -n "$env_value" ]; then echo "$env_value"; return; fi
  [ -f .env ] || return 0
  sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*//p" .env | tail -n 1 |
    sed -e 's/[[:space:]]#.*$//' -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

# ── tileserver-rs ─────────────────────────────────────────────────────────────
# Both names carry the same digest, so either one is the same image.
if [ -n "$(setting TILESERVER_IMAGE)" ]; then
  log "tileserver-rs: $(setting TILESERVER_IMAGE) (set in the environment or .env)"
else
  chosen=
  for image in $TILESERVER_IMAGES; do
    if docker image inspect "$image" >/dev/null 2>&1; then
      chosen=$image; log "tileserver-rs: $image (already on this machine)"; break
    fi
    if limited docker manifest inspect "$image" >/dev/null 2>&1; then
      chosen=$image; log "tileserver-rs: $image"; break
    fi
    log "tileserver-rs: $image is not available, trying the next source"
  done
  if [ -n "$chosen" ]; then
    TILESERVER_IMAGE=$chosen; export TILESERVER_IMAGE
  else
    log "WARNING tileserver-rs: no source answered; docker compose will try the default and report the error"
  fi
fi

# ── Tilemaker (desktop mode only) ─────────────────────────────────────────────
if [ "$mode" = desktop ]; then
  version=$(setting TILEMAKER_VERSION); version=${version:-$TILEMAKER_DEFAULT_VERSION}
  image="tilemaker:local-$version"
  if [ -n "$(setting TILEMAKER_CONTEXT)" ]; then
    log "tilemaker: local checkout $(setting TILEMAKER_CONTEXT) (set in the environment or .env)"
  elif docker image inspect "$image" >/dev/null 2>&1; then
    built_from=$(docker image inspect --format '{{ index .Config.Labels "org.vectormapforge.source" }}' "$image" 2>/dev/null || true)
    case "$built_from" in ''|'<no value>') built_from="a source not recorded (built before source labels)" ;; esac
    log "tilemaker: $image already built from $built_from; nothing is fetched"
  elif [ -n "$(setting TILEMAKER_REPO)" ]; then
    log "tilemaker: $(setting TILEMAKER_REPO)#$version (set in the environment or .env)"
  elif ! command -v git >/dev/null 2>&1; then
    log "WARNING tilemaker: git is not installed, so the mirror cannot be checked; using the default"
  else
    expected=
    [ "$version" = "$TILEMAKER_DEFAULT_VERSION" ] && expected=$TILEMAKER_DEFAULT_COMMIT
    chosen=
    for repo in $TILEMAKER_REPOS; do
      # No credential prompt for a deleted or private repository: fail at once instead.
      refs=$(GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false limited git ls-remote --tags "$repo" "refs/tags/$version" "refs/tags/$version^{}" 2>/dev/null || true)
      # An annotated tag lists the commit on its ^{} line; a lightweight tag on its only line.
      commit=$(echo "$refs" | awk '/\^\{\}$/ {peeled=$1} {first=first ? first : $1} END {print peeled ? peeled : first}')
      if [ -z "$commit" ]; then
        log "tilemaker: $repo has no tag $version, trying the next source"
      elif [ -n "$expected" ] && [ "$commit" != "$expected" ]; then
        log "tilemaker: $repo tag $version points to $commit, not the pinned $expected; trying the next source"
      else
        chosen=$repo; log "tilemaker: $repo#$version (commit $commit)"; break
      fi
    done
    if [ -n "$chosen" ]; then
      TILEMAKER_REPO=$chosen; export TILEMAKER_REPO
    else
      log "WARNING tilemaker: no source has $version${expected:+ at $expected}; docker compose will try the default and report the error"
    fi
  fi
fi

exec "$@"
