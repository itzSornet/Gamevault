#!/usr/bin/env bash
# Build the pacman package from a GameVault AppImage that is already on disk.
#
#   packaging/pacman/build-pacman.sh <version> <path/to/GameVault-<version>.AppImage> <out-dir>
#
# Runs on Arch (or in an archlinux container) as a normal user. Writes to
# <out-dir>:
#   gamevault-<version>-1-x86_64.pkg.tar.zst   the package
#   PKGBUILD                                   the recipe with version and checksums filled in
set -euo pipefail

ver=${1:?version, e.g. 2.1.0}
appimage=$(realpath "${2:?path to the AppImage}")
out=$(realpath -m "${3:?output folder}")
here=$(cd "$(dirname "$0")" && pwd)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$here/PKGBUILD" "$here/gamevault.desktop" "$work/"
# makepkg uses a source file that is already present instead of downloading it
cp "$appimage" "$work/gamevault-${ver}.AppImage"

cd "$work"
sed -i -e "s/^pkgver=.*/pkgver=${ver}/" -e "s/^pkgrel=.*/pkgrel=1/" PKGBUILD
# real checksums instead of SKIP
app_sum=$(sha256sum "gamevault-${ver}.AppImage" | cut -d' ' -f1)
desk_sum=$(sha256sum gamevault.desktop | cut -d' ' -f1)
sed -i "s/^sha256sums=.*/sha256sums=('${app_sum}' '${desk_sum}')/" PKGBUILD
grep -q "$app_sum" PKGBUILD

mkdir -p "$work/built"
PKGDEST="$work/built" makepkg -f --noconfirm --nodeps
mkdir -p "$out"
cp "$work"/built/gamevault-"${ver}"-1-x86_64.pkg.tar.zst "$out/"
cp PKGBUILD "$out/PKGBUILD"
ls -la "$out"
