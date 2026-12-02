/* Save folders named after an account: a SteamID64 (7656119…), a Steam
 * account ID (the number in Steam\userdata), or a launcher's UUID. The same
 * game saves under another number on another PC or Steam account (and some
 * loaders always use their own), and it only reads the folder of the number
 * it uses there. So a backup remembers where it came from, and a restore
 * writes into this PC's folder of that kind, whichever folder was picked.
 * No Electron imports.
 */
const fs = require('fs');
const path = require('path');
const { loginUserIds, accountId } = require('./save-steam.js');

const STEAM64 = /^7656119\d{10}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCOUNT = /^[1-9]\d{0,9}$/;
const CLEAR_LEAD_MS = 10 * 60 * 1000; // a folder this much newer than the rest is the one in use

const split = (p) => String(p || '').split(/[\\/]+/).filter(Boolean);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
function joinSegs(first, segs) {
  // keep the root: "C:" -> "C:\\", and on Linux "home" -> "/home"
  const root = /^[a-z]:$/i.test(first) ? first + path.sep : path.sep === '/' ? '/' + first : first;
  return segs.length ? path.join(root, ...segs) : root;
}
const isWinPath = (p) => /^[a-z]:([\\/]|$)/i.test(String(p || ''));
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };

/**
 * Steam account IDs on this PC: a folder in <steamDir>/userdata, or an account
 * signed in before (config/loginusers.vdf). Takes one Steam folder or several
 * (Linux: native and Flatpak Steam).
 */
function steamAccounts(steamDir) {
  const out = [];
  const add = (id) => { if (id && ACCOUNT.test(id) && !out.includes(id)) out.push(id); };
  for (const dir of [].concat(steamDir || []).filter(Boolean)) {
    try {
      for (const e of fs.readdirSync(path.join(dir, 'userdata'), { withFileTypes: true })) if (e.isDirectory()) add(e.name);
    } catch (_) {}
    try {
      for (const id of loginUserIds(fs.readFileSync(path.join(dir, 'config', 'loginusers.vdf'), 'utf8'))) add(accountId(id));
    } catch (_) {}
  }
  return out;
}

/** The Windows profile folder of a path inside a Wine/Proton prefix (…/pfx/drive_c/users/steamuser), or null. */
function prefixHomeOf(dir) {
  const s = String(dir || '');
  const m = /^(.*?[\\/]drive_c[\\/]users[\\/][^\\/]+)(?:[\\/]|$)/i.exec(s);
  return m && !/[\\/]users[\\/]public$/i.test(m[1]) ? m[1] : null;
}

/**
 * The kind of ID a folder name is, or null. A plain number only counts when
 * it is a Steam account on this PC, or when the kind is already known (a
 * backup said so), since lots of folders are just numbers.
 */
function idKind(name, { accounts = [], kind = null } = {}) {
  const n = String(name || '');
  if (kind) {
    if (kind === 'steam64') return STEAM64.test(n) ? kind : null;
    if (kind === 'uuid') return UUID.test(n) ? kind : null;
    if (kind === 'account') return ACCOUNT.test(n) && !STEAM64.test(n) ? kind : null;
    return null;
  }
  if (STEAM64.test(n)) return 'steam64';
  if (UUID.test(n)) return 'uuid';
  if (ACCOUNT.test(n) && accounts.includes(n)) return 'account';
  return null;
}

/**
 * Where a save folder sits: its ID segment (the last one), the folders above
 * it and the ones below. Stored with each backup.
 * @returns {{dir, id?, kind?, head?: string[], tail?: string[], installDir?, home?}}
 */
function describeSaveDir(dir, { accounts = [], installDir = null, home = null } = {}) {
  const out = { dir: String(dir || '') };
  if (installDir) out.installDir = String(installDir);
  if (home) out.home = String(home);
  // saves in a Proton prefix: its profile folder stands for C:\Users\<name>
  const winHome = prefixHomeOf(dir);
  if (winHome) out.winHome = winHome;
  const segs = split(dir);
  for (let i = segs.length - 1; i >= 1; i--) {
    const kind = idKind(segs[i], { accounts });
    if (kind) return { ...out, id: segs[i], kind, head: segs.slice(0, i), tail: segs.slice(i + 1) };
  }
  return out;
}

function newestIn(dir, limit = 2000) {
  let newest = 0, files = 0, bytes = 0;
  const walk = (d, depth) => {
    if (files > limit || depth > 8) return;
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile()) { try { const st = fs.statSync(full); files++; bytes += st.size; newest = Math.max(newest, st.mtimeMs); } catch (_) {} }
    }
  };
  walk(dir, 0);
  if (!newest) { try { newest = fs.statSync(dir).mtimeMs; } catch (_) {} }
  return { newest, files, bytes };
}

/** ID-named folders right inside dir, newest first. */
function idChildren(dir, opts) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
  return entries
    .filter((e) => e.isDirectory() && idKind(e.name, opts))
    .map((e) => ({ path: path.join(dir, e.name), name: e.name, ...newestIn(path.join(dir, e.name)) }))
    .sort((a, b) => b.newest - a.newest);
}

/** One folder, or several to ask about when none is clearly the one in use. */
function pickChild(children, tail) {
  const withTail = (c) => ({ ...c, path: tail && tail.length ? path.join(c.path, ...tail) : c.path });
  if (children.length === 1) return { target: withTail(children[0]).path };
  if (children.length > 1 && children[0].newest - children[1].newest > CLEAR_LEAD_MS) return { target: withTail(children[0]).path };
  return { pending: 'choose', choices: children.map(withTail) };
}

/**
 * A path from the backup's PC, here: same place under this game's install
 * folder or this user's profile. Windows and Linux both ways: a Windows
 * profile (C:\Users\a) is a Proton prefix's steamuser folder on Linux
 * (prefixHome), and a prefix's steamuser folder is the profile on Windows.
 */
function localize(dir, source, { installDir = null, home = null, prefixHome = null } = {}) {
  if (!dir) return [];
  const out = [];
  const d = split(dir);
  const under = (base, root) => {
    if (!base || !root) return null;
    const b = split(base), r = split(root);
    if (b.length > d.length || !b.every((s, i) => same(s, d[i]))) return null;
    return joinSegs(r[0], [...r.slice(1), ...d.slice(b.length)]);
  };
  // no install folder recorded: a Steam game's own folder (steamapps/common/<name>) still lines up
  const steamGame = () => {
    if (source.installDir || !installDir) return null;
    const i = d.findIndex((s, k) => same(s, 'steamapps') && same(d[k + 1] || '', 'common') && same(d[k + 2] || '', path.basename(installDir)));
    return i < 0 ? null : under(joinSegs(d[0], d.slice(1, i + 3)), installDir);
  };
  // a Windows profile path here: the prefix's profile on Linux, this profile on Windows
  const winProfile = prefixHome || (isWinPath(home) ? home : null);
  const tries = [
    under(source.installDir, installDir),
    steamGame(),
    isWinPath(source.home) ? under(source.home, winProfile) : under(source.home, home),
    under(source.winHome, winProfile),
    // the rest of C:\ (ProgramData, Public) inside the prefix
    prefixHome && isWinPath(dir) && same(d[0], 'C:') ? under('C:', path.dirname(path.dirname(prefixHome))) : null,
    dir,
  ];
  for (const p of tries) {
    if (p && !out.some((x) => same(x, p))) out.push(p);
  }
  return out;
}

/** Re-root a localized backup path at its ID container on this PC. */
function fromContainer(container, source) {
  if (!isDir(container)) return null;
  const kids = idChildren(container, { kind: source.kind });
  if (!kids.length) return { target: path.join(container, source.id, ...source.tail) }; // the game hasn't made one: same ID as before
  return pickChild(kids, source.tail);
}

/**
 * Where a restore writes.
 * @param {object} p
 * @param {string|null} p.chosen     the game's save folder here, if set
 * @param {object|null} p.source     describeSaveDir() of the backup (null for older backups)
 * @param {boolean} [p.exact]        write into chosen as it is (picked from the choices)
 * @param {string[]} [p.accounts]    Steam account IDs on this PC
 * @param {string[]} [p.topNames]    first path segment of each file in the backup
 * @param {string} [p.installDir]    this game's install folder here
 * @param {string} [p.home]          this user's profile folder
 * @param {string} [p.prefixHome]    Linux: the game's Proton prefix profile (…/pfx/drive_c/users/steamuser)
 * @returns {{target: string} | {pending: 'folder'} | {pending: 'choose', choices: object[]}}
 */
function resolveRestoreTarget({ chosen = null, source = null, exact = false, accounts = [], topNames = [], installDir = null, home = null, prefixHome = null }) {
  const src = source && source.kind && source.id && Array.isArray(source.head) && Array.isArray(source.tail) ? source : null;
  if (chosen && exact) return { target: chosen };

  if (chosen) {
    const segs = split(chosen);
    if (src) {
      // the ID folder itself (any number of that kind), or a folder inside it
      for (let i = segs.length - 1; i >= 1; i--) {
        if (!idKind(segs[i], { kind: src.kind })) continue;
        const below = segs.slice(i + 1);
        const prefix = below.length <= src.tail.length && below.every((s, k) => same(s, src.tail[k]));
        return { target: prefix ? path.join(chosen, ...src.tail.slice(below.length)) : chosen };
      }
      // a folder above it: find where the chosen folder sits in the backup's path
      const last = segs[segs.length - 1];
      for (let j = src.head.length - 1; j >= 0; j--) {
        if (!same(src.head[j], last)) continue;
        const r = fromContainer(path.join(chosen, ...src.head.slice(j + 1)), src);
        if (r) return r;
        break;
      }
      if (idChildren(chosen, { kind: src.kind }).length) return fromContainer(chosen, src);
      return { target: chosen };
    }
    // an older backup, or one with no ID in its path: only a picked folder
    // that holds ID folders (and a backup that doesn't start with one) moves down
    const anyId = (n) => idKind(n, { accounts });
    if (!anyId(segs[segs.length - 1]) && !topNames.some(anyId)) {
      const kids = idChildren(chosen, { accounts });
      if (kids.length) return pickChild(kids, []);
    }
    return { target: chosen };
  }

  // no save folder set on this PC: work it out from where the backup came from
  if (!source || !source.dir) return { pending: 'folder' };
  if (!src) {
    const dir = localize(source.dir, source, { installDir, home, prefixHome }).find(isDir);
    return dir ? { target: dir } : { pending: 'folder' };
  }
  const container = joinSegs(src.head[0], src.head.slice(1));
  for (const c of localize(container, source, { installDir, home, prefixHome })) {
    const r = fromContainer(c, src);
    if (r) return r;
  }
  return { pending: 'folder' };
}

module.exports = { steamAccounts, idKind, describeSaveDir, idChildren, resolveRestoreTarget, localize, prefixHomeOf };
