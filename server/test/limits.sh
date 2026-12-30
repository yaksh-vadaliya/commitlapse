#!/bin/sh
# Checks that every limit ends in a clear message. Restarts the running service with tiny limits,
# then puts the normal ones back. Needs the service from compose.yaml, and the internet.
#   server/test/limits.sh
cd "$(dirname "$0")/.." || exit 1
base=http://localhost:${PORT:-8080}/api/replays
fails=0
field() { python3 -c "import json,sys; print(json.load(sys.stdin).get('$1') or '')"; }
up() { env "$@" docker compose up --detach --wait api dispatcher proxy >/dev/null 2>&1; }
expect() { # expect NAME TEXT URL LINES
  id=$(curl -s "$base" -H 'content-type: application/json' -d "{\"url\":\"$3\",\"lines\":$4}" | field id)
  for _ in $(seq 60); do
    answer=$(curl -s "$base/$id")
    case $(echo "$answer" | field status) in done | failed) break ;; esac
    sleep 1
  done
  said=$(echo "$answer" | field error)
  case $said in *"$2"*) echo "ok    $1: $said" ;; *) echo "FAIL  $1: $answer"; fails=$((fails + 1)) ;; esac
}
trap 'up A=' EXIT
up MAX_MB_FAST=2 MAX_MB_LINES=5
expect "download limit" "larger than the 2 MB limit" https://github.com/preactjs/preact false
expect "download limit with line counts" "larger than the 5 MB limit for line counts" https://github.com/preactjs/preact true
up JOB_SECONDS=4
expect "time limit" "took longer than" https://github.com/denoland/deno false
up JOB_MEMORY=24m
expect "memory limit" "more memory" https://github.com/denoland/deno false
up MAX_TIMELINE_KB=20
expect "timeline limit" "too large to show" https://github.com/preactjs/preact false
left=$(docker ps --all --quiet --filter label=gittime=job | wc -l)
[ "$left" -eq 0 ] && echo "ok    no containers left behind" || { echo "FAIL  $left containers left behind"; fails=$((fails + 1)); }
exit $((fails > 0))
