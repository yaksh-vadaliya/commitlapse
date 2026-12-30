#!/bin/sh
# Builds small awkward repositories in a temporary folder and checks commitlapse on each.
#   tests/edge_cases.sh [path/to/commitlapse]
set -u
here=$(cd "$(dirname "$0")" && pwd)
bin=${1:-$here/../commitlapse/commitlapse}
bin=$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")
work=$(mktemp -d "${TMPDIR:-/tmp}/commitlapse-edge.XXXXXX")
trap 'rm -rf "$work"' EXIT
cd "$work" || exit 1
fails=0

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME="Ana" GIT_AUTHOR_EMAIL=ana@example.com GIT_COMMITTER_NAME="Ana" GIT_COMMITTER_EMAIL=ana@example.com
now=1700000000
save() { # save REPO MESSAGE
  now=$((now + 86400))
  git -C "$1" add -A && GIT_AUTHOR_DATE="$now +0530" GIT_COMMITTER_DATE="$now +0530" git -C "$1" commit -q --allow-empty -m "$2"
}
new() { git init -q -b main "$@" ; }
check() { # check NAME REPO [--fast]
  echo "$1"; shift
  python3 -I "$here/check_repo.py" "$bin" "$@" || fails=$((fails + 1))
}
expect() { # expect NAME STATUS TEXT command...
  name=$1; want=$2; text=$3; shift 3
  out=$("$@" 2>&1); got=$?
  if [ $got -eq "$want" ] && printf '%s' "$out" | grep -qF -- "$text"; then echo "$name"
  else echo "$name"; echo "  FAIL status $got, output: $out"; fails=$((fails + 1)); fi
}

mkdir plain
expect "a folder that isn't a repository" 1 "not a Git repository" "$bin" log plain
expect "a missing folder" 1 "no such folder" "$bin" log nowhere
new empty
expect "an empty repository" 1 "no commits yet" "$bin" log empty
expect "an empty repository, git reader" 1 "no commits yet" "$bin" log --reader git empty
expect "an empty repository, blood reader" 1 "no commits yet" "$bin" log --reader blood empty
expect "playing without a terminal" 2 "needs a terminal" "$bin" plain

new one; echo hi > one/a; save one "only commit"
check "a single commit" one

new odd
printf 'one\ntwo' > odd/no-newline; : > odd/empty; printf 'a\0b' > odd/data.bin; printf 'x\r\ny\r\n' > odd/crlf
save odd "start 🎉 with emoji"
printf 'text\nnow\n' > odd/data.bin; save odd "binary becomes text"
printf 'text\nnow\nmore\n' > odd/data.bin; save odd "text grows"
printf 'a\0c' > odd/data.bin; save odd "text becomes binary"
printf 'three\n' > odd/data.bin; save odd "and text again"
rm odd/data.bin; save odd "gone"
chmod +x odd/crlf; save odd "mode only"
ln -s crlf odd/link; save odd "a link"
rm odd/link; echo real > odd/link; save odd "link becomes file"
rm odd/link; mkdir odd/link; echo in > odd/link/in; save odd "file becomes folder"
rm -r odd/link; echo out > odd/link; save odd "folder becomes file"
printf 'q\n' > "odd/we ird \"name\"	tab"; printf 'q\n' > "odd/ünï-文件-🎉.txt"; save odd "strange names"
save odd "nothing changed"
deep=odd; for i in 1 2 3 4 5 6 7 8; do deep=$deep/a-rather-long-folder-name-$i; done; mkdir -p $deep; echo deep > $deep/file; save odd "a very long path"
GIT_AUTHOR_DATE="@1 +0000" GIT_COMMITTER_DATE="@1 +0000" git -C odd commit -q --allow-empty -m "$(printf 'a subject\non two lines\n\nand a body')"
check "awkward files, names, dates and messages" odd
check "the same, fast" odd --fast
expect "a subfolder of a repository" 0 "strange names" "$bin" log odd/a-rather-long-folder-name-1
git -C odd worktree add -q ../tree HEAD~3 2>/dev/null
check "a linked worktree with a detached HEAD" tree

new merges; echo 0 > merges/f; save merges start
for i in 1 2 3 4 5 6 7 8 9 10; do
  git -C merges switch -qc "b$i"; seq 1 "$i" > "merges/file$i"; save merges "work $i"; seq 1 "$((i * 2))" > "merges/file$i"; save merges "more $i"
  git -C merges switch -q main; echo "$i" >> merges/f; save merges "main $i"
  now=$((now + 60)); GIT_COMMITTER_DATE="$now +0000" git -C merges merge -q --no-ff -m "merge $i" "b$i"
done
check "many merges" merges

new outer; echo a > outer/a; save outer a
git -C outer -c protocol.file.allow=always submodule --quiet add "$work/one" sub 2>/dev/null; save outer "add submodule"
(cd outer/sub && git commit -q --allow-empty -m moved); save outer "move submodule"
check "a submodule" outer

git clone -q --bare odd bare.git; check "a bare repository" bare.git
git -C odd repack -qadf --write-midx 2>/dev/null; check "packed, with a multi-pack index" odd
new --object-format=sha256 sha256; echo a > sha256/a; save sha256 one; echo b >> sha256/a; save sha256 two
check "SHA-256" sha256

if git init -q -b main --ref-format=reftable reftable 2>/dev/null; then
  echo a > reftable/a; save reftable one
  expect "reftable falls back to git" 0 "one" "$bin" log reftable
fi

git clone -q --depth 3 "file://$work/merges" shallow
expect "a shallow clone starts from everything it holds" 0 '"partial":true' "$bin" export -o - shallow
git -C odd config uploadpack.allowFilter true
git clone -q --bare --filter=blob:none "file://$work/odd" light.git
expect "a light clone says why there are no line counts" 0 "light clone" "$bin" log light.git
check "a light clone, fast" light.git --fast

for r in blood git; do
  n=$("$bin" log --max 2 --reader $r merges | wc -l)
  sum=$("$bin" log --stat --max 2 --reader $r merges | awk -F'\t' 'NF==4{s+=$2-$3} END{print s}')
  echo "--max 2 with $r"; [ "$n" -eq 2 ] && [ "$sum" -eq "$(git -C merges ls-files | (cd merges && xargs cat) | wc -l)" ] || { echo "  FAIL: $n commits, $sum lines"; fails=$((fails + 1)); }
done

echo; [ $fails -eq 0 ] && echo "All good." || echo "$fails failed."
exit $((fails > 0))
