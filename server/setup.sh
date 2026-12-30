#!/bin/sh
# Writes server/.env with new random passwords. Leaves an existing file alone.
set -eu
file=$(cd "$(dirname "$0")" && pwd)/.env
[ -e "$file" ] && { echo "$file already exists."; exit 0; }
secret() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
umask 077
cat > "$file" <<END
POSTGRES_PASSWORD=$(secret)
S3_KEY=$(secret)
S3_SECRET=$(secret)
VISITOR_SECRET=$(secret)
END
echo "Wrote $file. Keep it private."
