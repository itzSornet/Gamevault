#!/usr/bin/env bash
# GameVault installer for Linux
#
#   curl -fsSL https://itzsornet.github.io/Gamevault/install.sh | bash
#
# Arch and Arch-based (pacman): adds the [gamevault] repository once and
#   installs the package. Updates: from inside GameVault, or `sudo pacman -Syu`.
#   Asks for your password (sudo) for those two steps only.
# Any other distro: puts the AppImage in ~/.local/share/gamevault, adds a menu
#   entry and a `gamevault` command. No root needed. It updates itself.
#
#   ... | bash -s -- --appimage    the AppImage even on Arch
#   ... | bash -s -- --uninstall   remove what this script installed
#
# Read it first if you like: it only touches the files named here.
set -euo pipefail

REPO=itzSornet/Gamevault
SERVER=https://itzsornet.github.io/Gamevault/x86_64
REPO_CONF=/etc/pacman.d/gamevault.conf
PACMAN_CONF=/etc/pacman.conf

mode=auto
for arg in "$@"; do
  case "$arg" in
    --appimage) mode=appimage ;;
    --uninstall) mode=uninstall ;;
    -h|--help) sed -n '2,16p' "$0" 2>/dev/null || true; exit 0 ;;
    *) echo "error: unknown option $arg" >&2; exit 1 ;;
  esac
done

say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(uname -m)" = x86_64 ] || die "GameVault is built for x86_64 only (this is $(uname -m))."

# Run as root (old instructions said "| sudo bash"): the AppImage still goes to
# the user who ran sudo, never to /root.
if [ "$(id -u)" -eq 0 ]; then
  SUDO=""
  TARGET_USER=${SUDO_USER:-}
else
  command -v sudo >/dev/null 2>&1 && SUDO=sudo || SUDO=""
  TARGET_USER=$(id -un)
fi
as_user() {
  if [ "$(id -u)" -eq 0 ] && [ -n "$TARGET_USER" ] && [ "$TARGET_USER" != root ]; then
    runuser -u "$TARGET_USER" -- "$@"
  else
    "$@"
  fi
}
user_home() { getent passwd "${TARGET_USER:-$(id -un)}" | cut -d: -f6; }

# ---------------------------------------------------------------- pacman ----
install_pacman() {
  if [ "$(id -u)" -ne 0 ] && [ -z "$SUDO" ]; then die "sudo is needed to install with pacman."; fi
  say "Adding the [gamevault] repository"
  $SUDO mkdir -p /etc/pacman.d
  printf '[gamevault]\nServer = %s\nSigLevel = Optional TrustAll\n' "$SERVER" | $SUDO tee "$REPO_CONF" >/dev/null
  if ! grep -q 'gamevault\.conf' "$PACMAN_CONF"; then
    printf '\n# GameVault package repository\nInclude = %s\n' "$REPO_CONF" | $SUDO tee -a "$PACMAN_CONF" >/dev/null
  fi
  say "Installing gamevault"
  # -y syncs the new repo; a full -u is your call, not this script's
  $SUDO pacman -Sy --noconfirm --needed gamevault
  echo
  echo "Done. Start GameVault from your app menu, or run: gamevault"
  echo "Updates: GameVault offers them itself (or run: sudo pacman -Syu)"
}

# -------------------------------------------------------------- AppImage ----
install_appimage() {
  local home dir apps bin icons json url sum
  home=$(user_home)
  [ -n "$home" ] || die "could not find the home folder of ${TARGET_USER:-this user}."
  dir="$home/.local/share/gamevault"
  apps="$home/.local/share/applications"
  bin="$home/.local/bin"
  icons="$home/.local/share/icons/hicolor/256x256/apps"
  command -v curl >/dev/null 2>&1 || die "curl is needed."

  say "Finding the latest release"
  json=$(curl -fsSL -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$REPO/releases/latest") \
    || die "could not reach GitHub."
  # the AppImage's download link and the sha256 GitHub lists for it
  url=$(printf '%s' "$json" | grep -o '"browser_download_url": *"[^"]*\.AppImage"' | head -1 | sed 's/.*"\(https[^"]*\)"/\1/')
  [ -n "$url" ] || die "the latest release has no AppImage yet. See https://github.com/$REPO/releases"
  # an asset lists "digest" a few plain fields before its "browser_download_url"
  sum=$(printf '%s' "$json" | tr -d '\n' | grep -o '"digest": *"sha256:[0-9a-f]\{64\}"[^{}]*"browser_download_url": *"[^"]*\.AppImage"' \
    | head -1 | grep -o 'sha256:[0-9a-f]\{64\}' | cut -d: -f2 || true)

  tmp=$(mktemp -d)   # global: the EXIT trap runs after this function returns
  trap 'rm -rf "${tmp:-}"' EXIT
  say "Downloading $(basename "$url")"
  curl -fL --retry 3 --progress-bar -o "$tmp/GameVault.AppImage" "$url"
  if [ -n "$sum" ]; then
    echo "$sum  $tmp/GameVault.AppImage" | sha256sum -c --quiet - || die "the download did not match its checksum."
  else
    echo "   (GitHub listed no checksum for it; skipping the check)"
  fi
  chmod 755 "$tmp/GameVault.AppImage"

  # the icon from inside the AppImage (extracting needs no FUSE)
  ( cd "$tmp" && ./GameVault.AppImage --appimage-extract 'usr/share/icons/hicolor/0x0/apps/gamevault.png' >/dev/null 2>&1 ) || true

  say "Installing to $dir"
  as_user mkdir -p "$dir" "$apps" "$bin" "$icons"
  as_user install -m 755 "$tmp/GameVault.AppImage" "$dir/GameVault.AppImage"
  if [ -f "$tmp/squashfs-root/usr/share/icons/hicolor/0x0/apps/gamevault.png" ]; then
    as_user install -m 644 "$tmp/squashfs-root/usr/share/icons/hicolor/0x0/apps/gamevault.png" "$icons/gamevault.png"
  fi
  # A wrapper, not a symlink: `gamevault --screenshot` from a Wayland compositor
  # keybind must carry --ozone-platform-hint=auto itself, or the first launch
  # starts under XWayland.
  as_user rm -f "$bin/gamevault"
  as_user tee "$bin/gamevault" >/dev/null <<EOF
#!/bin/sh
exec "$dir/GameVault.AppImage" --ozone-platform-hint=auto "\$@"
EOF
  as_user chmod 755 "$bin/gamevault"
  # a fixed file name: the AppImage updates itself in place, the entry stays valid
  as_user tee "$apps/gamevault.desktop" >/dev/null <<EOF
[Desktop Entry]
Type=Application
Name=GameVault
GenericName=Game Library & Tracker
Comment=Modern personal game library manager, playtime tracker, and launcher
Exec="$dir/GameVault.AppImage" --ozone-platform-hint=auto %U
Icon=gamevault
Terminal=false
StartupNotify=true
StartupWMClass=GameVault
Categories=Game;Utility;
Keywords=game;launcher;steam;epic;tracker;library;
EOF
  command -v update-desktop-database >/dev/null 2>&1 && as_user update-desktop-database "$apps" >/dev/null 2>&1 || true

  echo
  echo "Done. Start GameVault from your app menu, or run: $bin/gamevault"
  echo "It updates itself when a new version is out."
  # (no grep -q in a pipe: with pipefail, the early exit fails the pipe)
  if ! ldconfig -p 2>/dev/null | grep 'libfuse\.so\.2' >/dev/null; then
    echo
    echo "Note: AppImages need FUSE 2 to start. If GameVault doesn't open, install it:"
    echo "  Debian/Ubuntu: sudo apt install libfuse2   (Ubuntu 24.04+: libfuse2t64)"
    echo "  Fedora:        sudo dnf install fuse-libs"
    echo "  openSUSE:      sudo zypper install libfuse2"
  fi
  case ":$PATH:" in *":$bin:"*) ;; *) echo; echo "($bin is not on your PATH; the menu entry works anyway.)" ;; esac
}

# ------------------------------------------------------------- uninstall ----
uninstall() {
  local home; home=$(user_home)
  if [ -f "$home/.local/share/gamevault/GameVault.AppImage" ]; then
    say "Removing the AppImage install"
    rm -f "$home/.local/share/gamevault/GameVault.AppImage" "$home/.local/bin/gamevault" \
      "$home/.local/share/applications/gamevault.desktop" "$home/.local/share/icons/hicolor/256x256/apps/gamevault.png"
    rmdir "$home/.local/share/gamevault" 2>/dev/null || true
  fi
  if command -v pacman >/dev/null 2>&1 && pacman -Q gamevault >/dev/null 2>&1; then
    say "Removing the pacman package"
    $SUDO pacman -R --noconfirm gamevault
  fi
  if [ -f "$REPO_CONF" ]; then
    say "Removing the [gamevault] repository"
    $SUDO rm -f "$REPO_CONF"
    $SUDO sed -i '/^# GameVault package repository$/d;\#^Include = /etc/pacman.d/gamevault.conf$#d' "$PACMAN_CONF"
  fi
  echo "Done. Your library and settings are kept in ~/.config/GameVault."
}

case "$mode" in
  uninstall) uninstall ;;
  appimage) install_appimage ;;
  auto) if command -v pacman >/dev/null 2>&1; then install_pacman; else install_appimage; fi ;;
esac
