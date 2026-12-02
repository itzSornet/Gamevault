/* Steam on Linux, for save backups: where Steam is (native, Flatpak, Snap),
 * every library it knows (libraryfolders.vdf, so /mnt/steam and other drives
 * count), each game's Proton prefix, and the accounts signed in on this PC.
 * Pure functions with the file system read through small helpers, so the
 * tests can point them at fixture folders. No Electron imports.
 */
const fs = require('fs');
const path = require('path');

const STEAM64_BASE = 76561197960265728n;
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
const real = (p) => { try { return fs.realpathSync(p); } catch (_) { return p; } };

/** Every place Steam installs itself on Linux, existing ones first come first. */
function linuxSteamRoots(home) {
  if (!home) return [];
  const flat = path.join(home, '.var', 'app', 'com.valvesoftware.Steam');
  const all = [
    path.join(home, '.steam', 'steam'),
    path.join(home, '.steam', 'root'),
    path.join(home, '.local', 'share', 'Steam'),
    path.join(flat, '.local', 'share', 'Steam'),
    path.join(flat, 'data', 'Steam'),
    path.join(flat, '.steam', 'steam'),
    path.join(home, 'snap', 'steam', 'common', '.local', 'share', 'Steam'),
    path.join(home, 'snap', 'steam', 'common', '.steam', 'steam'),
    path.join(home, '.steam', 'debian-installation'),
  ];
  return dedupe(all.filter(isDir));
}

/** Same folder reached through symlinks (~/.steam/steam -> ~/.local/share/Steam) only once. */
function dedupe(dirs) {
  const seen = new Set();
  const out = [];
  for (const d of dirs) {
    if (!d) continue;
    let key = real(d);
    if (process.platform === 'win32') key = key.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/** Library paths in a libraryfolders.vdf (old and new layouts). */
function parseLibraryFolders(text) {
  const out = [];
  const s = String(text || '');
  // new: "0" { "path" "/mnt/steam/Steam" ... }
  for (const m of s.matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/gi)) out.push(m[1].replace(/\\\\/g, '\\'));
  // old: "1" "D:\\SteamLibrary"
  for (const m of s.matchAll(/^\s*"\d+"\s+"((?:[^"\\]|\\.)+)"\s*$/gm)) out.push(m[1].replace(/\\\\/g, '\\'));
  // ("apps" lists "<appid>" "<size>" in the same shape: only paths count)
  return [...new Set(out.filter((p) => /^(\/|[a-z]:\\)/i.test(p)))];
}

/** Every Steam library: the roots and what their libraryfolders.vdf lists, existing only. */
function steamLibraries(roots) {
  const libs = [];
  for (const root of roots || []) {
    if (!isDir(root)) continue;
    libs.push(root);
    for (const rel of [['steamapps', 'libraryfolders.vdf'], ['config', 'libraryfolders.vdf']]) {
      try { libs.push(...parseLibraryFolders(fs.readFileSync(path.join(root, ...rel), 'utf8'))); } catch (_) {}
    }
  }
  return dedupe(libs.filter((l) => isDir(path.join(l, 'steamapps'))));
}

/**
 * Proton prefixes (…/compatdata/<id>/pfx) for a game, in any library.
 * ids: the Steam app ID, and the ID GameVault launches a non-Steam game under.
 */
function protonPrefixes(ids, libraries) {
  const out = [];
  for (const id of [].concat(ids || [])) {
    if (id == null || !/^[A-Za-z0-9_-]{1,80}$/.test(String(id))) continue;
    for (const lib of libraries || []) {
      const pfx = path.join(lib, 'steamapps', 'compatdata', String(id), 'pfx');
      if (isDir(path.join(pfx, 'drive_c'))) out.push(pfx);
    }
  }
  return dedupe(out);
}

/** The Windows profile folder inside a prefix (C:\users\steamuser). */
function prefixUser(pfx) {
  if (!pfx) return null;
  const users = path.join(pfx, 'drive_c', 'users');
  if (isDir(path.join(users, 'steamuser'))) return path.join(users, 'steamuser');
  // a Wine prefix made outside Steam: the one user that isn't Public
  try {
    const names = fs.readdirSync(users, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== 'Public').map((e) => e.name);
    if (names.length === 1) return path.join(users, names[0]);
  } catch (_) {}
  return path.join(users, 'steamuser');
}

/** SteamID64s in a loginusers.vdf. */
function loginUserIds(text) {
  return [...new Set([...String(text || '').matchAll(/"(7656119\d{10})"\s*\{/g)].map((m) => m[1]))];
}

/** SteamID64 -> the account ID Steam names userdata folders after. */
function accountId(steam64) {
  try {
    const n = BigInt(String(steam64)) - STEAM64_BASE;
    return n > 0n && n < 4294967296n ? String(n) : null;
  } catch (_) { return null; }
}

module.exports = { linuxSteamRoots, parseLibraryFolders, steamLibraries, protonPrefixes, prefixUser, loginUserIds, accountId, dedupe };
