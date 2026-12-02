#!/usr/bin/env bash
# Write the AUR package gamevault-bin for a PUBLISHED release.
#
#   packaging/aur/make-aur.sh 2.1.0 <aur-checkout>
#
# <aur-checkout> is a clone of ssh://aur@aur.archlinux.org/gamevault-bin.git
# (or any empty folder). The recipe is the pacman one from packaging/pacman,
# renamed to gamevault-bin, with the release AppImage's checksum filled in.
# Writes PKGBUILD, gamevault.desktop and .SRCINFO; never commits or pushes.
set -euo pipefail

ver=${1:?version, e.g. 2.1.0}
dest=$(realpath -m "${2:?folder for the AUR files}")
here=$(cd "$(dirname "$0")" && pwd)
pacman_dir="$here/../pacman"
url="https://github.com/itzSornet/Gamevault/releases/download/v${ver}/GameVault-${ver}.AppImage"

mkdir -p "$dest"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fL --retry 3 -o "$tmp/app.AppImage" "$url"
app_sum=$(sha256sum "$tmp/app.AppImage" | cut -d' ' -f1)

cp "$pacman_dir/gamevault.desktop" "$dest/gamevault.desktop"
desk_sum=$(sha256sum "$dest/gamevault.desktop" | cut -d' ' -f1)

sed -e "s/^pkgname=.*/pkgname=gamevault-bin/" \
    -e "s/^pkgver=.*/pkgver=${ver}/" \
    -e "s/^pkgrel=.*/pkgrel=1/" \
    -e "s/^pkgdesc=\"\(.*\)\"/pkgdesc=\"\1 (binary release)\"/" \
    -e "s/^conflicts=.*/conflicts=('gamevault')/" \
    -e "s/^sha256sums=.*/sha256sums=('${app_sum}' '${desk_sum}')/" \
    "$pacman_dir/PKGBUILD" > "$dest/PKGBUILD"
# the CI note above source= is about the pacman build only
sed -i '/^# The AppImage from the GitHub release/,/^# this file under the same name/d' "$dest/PKGBUILD"

(cd "$dest" && makepkg --printsrcinfo > .SRCINFO)
echo "Wrote $dest/{PKGBUILD,gamevault.desktop,.SRCINFO}"
echo "Check with: cd '$dest' && makepkg -si   then commit and push to the AUR yourself."
