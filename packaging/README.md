# Packaging

How a GameVault release reaches Windows and Linux users.

## 1. Tag → draft release (automatic)

Bump `version` in `package.json`, commit on `main`, then push a tag `v<version>`.
`.github/workflows/release.yml` creates one draft release and uploads into it:

| File | For |
| --- | --- |
| the Setup `.exe`, its `.blockmap`, `latest.yml` | Windows installer and its update feed |
| `GameVault-<ver>.AppImage`, `latest-linux.yml` | AppImage and its update feed (AppImages update themselves) |
| `gamevault-<ver>-1-x86_64.pkg.tar.zst`, `PKGBUILD` | pacman package (built from `packaging/pacman`) and its filled-in recipe |

Nothing reaches users while the release is a draft.

## 2. Publish (by hand)

Check the draft on GitHub, write the notes, publish. From then on Windows and
AppImage copies offer the update.

## 3. pacman repository on gh-pages (automatic on publish)

Publishing the release runs `.github/workflows/pacman-repo.yml`: it puts the
release's package in the repository served from the `gh-pages` branch
(`https://itzsornet.github.io/Gamevault/x86_64`) and refreshes `install.sh`
(from `packaging/install.sh`) and the page there. pacman installs then update
from inside GameVault (it downloads the package from the release, checks the
sha256 GitHub lists for it, and installs it with `pkexec pacman -U`, or in a
terminal when the desktop has no polkit agent), or with `sudo pacman -Syu`.

To redo it for a tag: run the workflow by hand (Actions → Update the pacman
repository → Run workflow), or locally:

```bash
git worktree add ../gv-pages gh-pages
packaging/pacman/update-repo.sh <ver> ../gv-pages   # downloads the published package, commits, doesn't push
git -C ../gv-pages push origin gh-pages
git worktree remove ../gv-pages
```

The package is about 90 MB and GitHub refuses files over 100 MB; the script
stops if a package gets too big. Every release adds its package to the branch
history, so the branch grows by ~90 MB a release (GitHub Pages sites are
limited to 1 GB).

## 4. AUR `gamevault-bin` (by hand, after publishing)

```bash
git clone ssh://aur@aur.archlinux.org/gamevault-bin.git ../gamevault-bin
packaging/aur/make-aur.sh <ver> ../gamevault-bin     # PKGBUILD + .SRCINFO, doesn't commit
cd ../gamevault-bin && makepkg -si                   # try it
git add PKGBUILD .SRCINFO gamevault.desktop && git commit -m "<ver>" && git push
```

Needs an AUR account with an SSH key.

## Building locally

```bash
npm run build:linux                                         # dist/GameVault-<ver>.AppImage
packaging/pacman/build-pacman.sh <ver> dist/GameVault-<ver>.AppImage dist/pacman
```

## What must not change

- `appId` `com.gamevault.app`, `productName` `GameVault`, package/executable name
  `gamevault`: the settings folder is `~/.config/GameVault`, the same one 1.3.1
  used, so an update opens the existing library.
- Desktop entries start GameVault with `--ozone-platform-hint=auto` (native
  Wayland where there is one). Electron 29 only takes this from the command line.
