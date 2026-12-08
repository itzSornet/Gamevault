#!/usr/bin/env bash
# Point the pacman repository on the gh-pages branch at a published release.
#
#   git worktree add ../gv-pages gh-pages      # or any gh-pages checkout
#   packaging/pacman/update-repo.sh 2.1.0 ../gv-pages [package-file]
#
# Downloads gamevault-<ver>-1-x86_64.pkg.tar.zst from the PUBLISHED GitHub
# release (CI builds it into the draft), rebuilds the repo database with only
# that package, and updates the version shown on the page. It commits in the
# gh-pages checkout but never pushes: check it, then push yourself.
# A package file given as third argument is used instead of downloading.
set -euo pipefail

ver=${1:?version, e.g. 2.1.0}
here=$(cd "$(dirname "$0")" && pwd)
pages=$(realpath "${2:?path to a gh-pages checkout}")
local_pkg=${3:+$(realpath "$3")}
pkg="gamevault-${ver}-1-x86_64.pkg.tar.zst"
url="https://github.com/itzSornet/Gamevault/releases/download/v${ver}/${pkg}"

[ "$(git -C "$pages" rev-parse --abbrev-ref HEAD)" = gh-pages ] || { echo "error: $pages is not on gh-pages" >&2; exit 1; }
command -v repo-add >/dev/null || { echo "error: repo-add (pacman) is needed" >&2; exit 1; }

cd "$pages/x86_64"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
if [ -n "$local_pkg" ]; then cp "$local_pkg" "$tmp/$pkg"; else curl -fL --retry 3 -o "$tmp/$pkg" "$url"; fi
# a real package, and the version we asked for
bsdtar -xOf "$tmp/$pkg" .PKGINFO | grep -qx "pkgver = ${ver}-1"

# GitHub Pages serves one file up to 100 MB; only the current version is kept
size=$(stat -c %s "$tmp/$pkg")
[ "$size" -lt 100000000 ] || { echo "error: $pkg is $size bytes, over GitHub's 100 MB file limit" >&2; exit 1; }

rm -f gamevault-*.pkg.tar.zst gamevault.db* gamevault.files*
mv "$tmp/$pkg" .
repo-add -q gamevault.db.tar.zst "$pkg"
# Pages doesn't serve symlinks: plain copies under the names pacman asks for
cp --remove-destination gamevault.db.tar.zst gamevault.db
cp --remove-destination gamevault.files.tar.zst gamevault.files
rm -f gamevault.db.tar.zst gamevault.files.tar.zst gamevault.db.tar.zst.old gamevault.files.tar.zst.old

cd "$pages"
cp "$here/../install.sh" install.sh
sed -i -E \
  -e "s/GameVault-[0-9]+\.[0-9]+\.[0-9]+\.AppImage/GameVault-${ver}.AppImage/g" \
  -e "s#(<th>Version</th><td>)[^<]*#\1${ver}-1#" \
  -e "s#install\.sh \| sudo bash#install.sh | bash#g" \
  index.html
sed -i -E "s/[0-9]+\.[0-9]+\.[0-9]+-[0-9]+-x86_64\.pkg/${ver}-1-x86_64.pkg/g" README.md

git add -A x86_64 install.sh index.html README.md
git -c user.name="${GIT_NAME:-$(git config user.name || echo gamevault)}" -c user.email="${GIT_EMAIL:-$(git config user.email || echo gamevault@users.noreply.github.com)}" commit -q -m "repo: gamevault ${ver}-1"
git log --stat -1
echo
echo "Committed on gh-pages (not pushed). Push with: git -C '$pages' push origin gh-pages"
