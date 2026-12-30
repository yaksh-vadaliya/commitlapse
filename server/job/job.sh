#!/bin/sh
# Reads one public GitHub repository. Runs inside the job container and nowhere else.
#
#   job OWNER NAME fast|lines MAX_MB
#
# The compressed timeline goes to stdout. Progress goes to stderr as lines that start with "@".
# Nothing from the repository is ever run, built or checked out, and submodules are not fetched.
set -u
owner=$1 name=$2 detail=$3 max_mb=$4

# Leave with a reason the dispatcher understands. git may be half way through a line of progress, so
# start a new one.
stop() {
  why=$1
  # When the kernel killed something for its memory, that is the real reason.
  grep -q '^oom_kill [1-9]' /sys/fs/cgroup/memory.events 2>/dev/null && why=memory
  printf '\n@fail %s\n' "$why" >&2
  exit 1
}

# The API has checked these already. This is the last door, so it checks again.
case $owner in '' | -* | *[!A-Za-z0-9-]*) stop bad-name ;; esac
case $name in '' | . | .. | -* | *[!A-Za-z0-9._-]*) stop bad-name ;; esac

export HOME=/work GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
[ "$detail" = lines ] && filter='' || filter=--filter=blob:none

echo "@stage download" >&2
# git prints progress with carriage returns.
(git -c protocol.allow=never -c protocol.https.allow=always -c credential.helper= -c core.hooksPath=/dev/null \
  -c "http.proxy=$JOB_PROXY" -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=60 \
  clone --bare --single-branch --no-tags --template= --progress $filter \
  -- "https://github.com/$owner/$name.git" /work/repo.git 2>&1; echo "@exit $?") | stdbuf -oL tr '\r' '\n' >&2 &
clone=$!

# Stop when the copy grows past the limit.
while kill -0 $clone 2>/dev/null; do
  used=$(du -sm /work 2>/dev/null | cut -f1)
  [ "${used:-0}" -gt "$max_mb" ] && stop too-big
  sleep 0.2
done
wait $clone
git -C /work/repo.git rev-parse --quiet --verify HEAD^0 >/dev/null 2>&1 || stop download
[ "$(du -sm /work | cut -f1)" -gt "$max_mb" ] && stop too-big

echo "@head $(git -C /work/repo.git rev-parse HEAD)" >&2
echo "@stage read" >&2
[ "$detail" = lines ] && fast='' || fast=--fast
commitlapse export /work/repo.git --name "$owner/$name" $fast -o /work/out.gz >&2 || stop read
rm -rf /work/repo.git
echo "@stage save" >&2
cat /work/out.gz
echo "@done" >&2
