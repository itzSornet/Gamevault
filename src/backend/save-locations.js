/* Where does a game keep its saves? Asks PCGamingWiki (the source the Ludusavi
 * manifest is built from) for the game's "Save game data location" entries,
 * turns the {{p|...}} path templates into real paths, and returns the folders
 * that exist on this PC. On Windows: the Windows entries. On Linux: the Linux
 * entries for native games, and the Windows entries inside the game's Proton
 * prefix (compatdata/<appid>/pfx/drive_c/users/steamuser) for Windows games.
 * No Electron imports.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { linuxSteamRoots, steamLibraries, protonPrefixes, prefixUser } = require('./save-steam.js');

const API = 'https://www.pcgamingwiki.com/w/api.php';
const UA = 'GameVault/2.0 (save backups; https://github.com/itzSornet/Gamevault)';

async function wiki(params, doFetch) {
  const q = new URLSearchParams({ format: 'json', formatversion: '2', ...params });
  const res = await doFetch(`${API}?${q}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`PCGamingWiki answered ${res.status}`);
  return res.json();
}

async function findPage({ name, steamAppId }, doFetch) {
  if (steamAppId && /^\d+$/.test(String(steamAppId))) {
    const j = await wiki({ action: 'cargoquery', tables: 'Infobox_game', fields: 'Infobox_game._pageName=page', where: `Infobox_game.Steam_AppID HOLDS "${steamAppId}"`, limit: '1' }, doFetch);
    const hit = j.cargoquery && j.cargoquery[0] && j.cargoquery[0].title && j.cargoquery[0].title.page;
    if (hit) return hit;
  }
  if (!name) return null;
  const j = await wiki({ action: 'opensearch', search: String(name).slice(0, 120), limit: '1', namespace: '0', redirects: 'resolve' }, doFetch);
  return Array.isArray(j) && j[1] && j[1][0] ? j[1][0] : null;
}

/** Split "a|{{p|b|c}}|d" on top-level pipes. */
function splitTop(s) {
  const parts = [];
  let depth = 0, cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s.startsWith('{{', i)) { depth++; cur += '{{'; i++; continue; }
    if (s.startsWith('}}', i)) { depth--; cur += '}}'; i++; continue; }
    if (s[i] === '|' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += s[i];
  }
  parts.push(cur);
  return parts;
}

/** The raw save paths for one platform (Windows, Linux, Steam…) from a page's wikitext. */
function parseSavePaths(wikitext, platform = 'Windows') {
  const out = [];
  const name = String(platform).replace(/[^A-Za-z0-9 ]/g, '');
  const re = new RegExp(`\\{\\{\\s*Game data\\/saves\\s*\\|\\s*${name}\\s*\\|`, 'gi');
  let m;
  while ((m = re.exec(wikitext))) {
    // read to the matching }} of this template
    let depth = 1, i = re.lastIndex, body = '';
    while (i < wikitext.length && depth > 0) {
      if (wikitext.startsWith('{{', i)) { depth++; body += '{{'; i += 2; continue; }
      if (wikitext.startsWith('}}', i)) { depth--; if (depth) body += '}}'; i += 2; continue; }
      body += wikitext[i++];
    }
    for (const raw of splitTop(body)) {
      const p = raw.replace(/<!--[\s\S]*?-->/g, '').replace(/<\/?code>/gi, '').replace(/\{\{\s*note\s*\|[\s\S]*?\}\}/gi, '').trim();
      if (p) out.push(p);
    }
  }
  return out;
}

function tokenMap({ installDir, home, documents, steamDir, ubisoftDir }) {
  const env = process.env;
  const appdata = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return {
    game: installDir || null,
    steam: steamDir || 'C:\\Program Files (x86)\\Steam',
    // Ubisoft Connect's own folder (games bought on Steam often save there too)
    uplay: ubisoftDir || 'C:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher',
    ubisoftconnect: ubisoftDir || 'C:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher',
    uid: '*',
    steamid: '*',
    username: os.userInfo().username,
    userprofile: home,
    'userprofile\\documents': documents || path.join(home, 'Documents'),
    'userprofile\\appdata\\locallow': path.join(home, 'AppData', 'LocalLow'),
    appdata,
    localappdata: local,
    programdata: env.PROGRAMDATA || 'C:\\ProgramData',
    public: env.PUBLIC || 'C:\\Users\\Public',
    windir: env.WINDIR || 'C:\\Windows',
  };
}

const existing = (...c) => c.find((p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } });

/** Windows templates inside a Proton prefix. With no prefix, only {{p|game}} and {{p|steam}} are known. */
function protonTokens({ pfx, installDir, steamDir }) {
  const user = pfx ? prefixUser(pfx) : null;
  const c = pfx ? path.join(pfx, 'drive_c') : null;
  const at = (...s) => (user ? path.join(user, ...s) : null);
  const ubi = c && path.join(c, 'Program Files (x86)', 'Ubisoft', 'Ubisoft Game Launcher');
  return {
    game: installDir || null,
    steam: steamDir || null, // Steam Cloud's userdata is Linux Steam's own
    uplay: ubi,
    ubisoftconnect: ubi,
    uid: '*',
    steamid: '*',
    username: user ? path.basename(user) : null,
    userprofile: user,
    // older prefixes name it "My Documents"
    'userprofile\\documents': user ? existing(at('Documents'), at('My Documents')) || at('Documents') : null,
    'userprofile\\appdata\\locallow': at('AppData', 'LocalLow'),
    appdata: at('AppData', 'Roaming'),
    localappdata: at('AppData', 'Local'),
    programdata: c && path.join(c, 'ProgramData'),
    public: c && path.join(c, 'users', 'Public'),
    windir: c && path.join(c, 'windows'),
  };
}

/** Linux templates for native games. */
function linuxTokens({ home, installDir, steamDir, env = process.env }) {
  return {
    game: installDir || null,
    steam: steamDir || (home ? path.join(home, '.local', 'share', 'Steam') : null),
    uid: '*',
    steamid: '*',
    username: os.userInfo().username,
    linuxhome: home,
    xdgdatahome: env.XDG_DATA_HOME || path.join(home, '.local', 'share'),
    xdgconfighome: env.XDG_CONFIG_HOME || path.join(home, '.config'),
  };
}

/** Replace {{p|...}} with real folders. Returns null for registry/unknown paths. */
function expand(raw, tokens) {
  let unknown = false;
  const s = raw.replace(/\{\{\s*p\s*\|\s*([^}]+?)\s*\}\}/gi, (_, key) => {
    const k = key.toLowerCase().replace(/\//g, '\\');
    if (k.startsWith('hk')) { unknown = true; return ''; }
    const v = tokens[k];
    if (v == null) { unknown = true; return ''; }
    return v;
  });
  if (unknown || /\{\{|\}\}/.test(s)) return null;
  if (s.trim().startsWith('/')) {
    // a Linux folder (native game, or a Proton prefix): the wiki's backslashes become slashes
    const posix = s.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '');
    return posix || null;
  }
  const clean = s.replace(/\//g, '\\').replace(/\\+$/, '').trim();
  return /^[a-z]:\\/i.test(clean) ? clean : null;
}

const hasGlob = (seg) => /[*?<>]/.test(seg);
function globRe(seg) {
  return new RegExp('^' + seg.replace(/<[^>]*>/g, '*').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
}

const exists = (p) => { try { fs.accessSync(p); return true; } catch (_) { return false; } };

/** Expand "*" segments against the disk; returns existing folders. */
function resolveOnDisk(p) {
  const posix = p.startsWith('/');
  const segs = posix ? p.split('/') : p.split('\\');
  let paths = [posix ? '/' : segs[0] + '\\'];
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i];
    if (!seg) continue;
    const next = [];
    for (const base of paths) {
      if (hasGlob(seg)) {
        let entries = [];
        try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch (_) { continue; }
        const re = globRe(seg);
        for (const e of entries) if (re.test(e.name)) next.push(path.join(base, e.name));
      } else if (posix && !exists(path.join(base, seg))) {
        // Linux folders are case-sensitive and the wiki's spelling may not match
        let entries = [];
        try { entries = fs.readdirSync(base); } catch (_) { continue; }
        const low = seg.toLowerCase();
        for (const n of entries) if (n.toLowerCase() === low) next.push(path.join(base, n));
      } else {
        next.push(path.join(base, seg));
      }
      if (next.length > 50) break;
    }
    paths = next.filter(exists);
    if (!paths.length) return [];
  }
  // a file pattern at the end means its folder
  return [...new Set(paths.map((x) => {
    try { return fs.statSync(x).isDirectory() ? x : path.dirname(x); } catch (_) { return null; }
  }).filter(Boolean))];
}

function folderStats(dir, limit = 4000) {
  let files = 0, bytes = 0, newest = 0;
  const walk = (d, depth) => {
    if (files > limit || depth > 12) return;
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile()) {
        try { const st = fs.statSync(full); files++; bytes += st.size; newest = Math.max(newest, st.mtimeMs); } catch (_) {}
      }
    }
  };
  walk(dir, 0);
  return { files, bytes, newest };
}

/**
 * Which raw paths to read, and what fills their templates, on this platform.
 * @returns {{raws: string[], tokens: object}[]}
 */
function pathSets(text, game, opts = {}) {
  const plat = opts.platform || process.platform;
  const home = opts.home || os.homedir();
  const windows = parseSavePaths(text, 'Windows');
  const steamCloud = parseSavePaths(text, 'Steam');
  if (plat !== 'linux') {
    const tokens = tokenMap({ installDir: game.installDir, home, documents: opts.documents, steamDir: opts.steamDir, ubisoftDir: opts.ubisoftDir });
    return [{ raws: [...windows, ...steamCloud], tokens }];
  }
  const native = linuxTokens({ home, installDir: game.installDir, steamDir: opts.steamDir, env: opts.env || process.env });
  const sets = [{ raws: [...parseSavePaths(text, 'Linux'), ...steamCloud], tokens: native }];
  // a Windows game under Proton: its prefix, in whichever library holds it
  const libs = opts.libraries || steamLibraries(opts.steamDirs || linuxSteamRoots(home));
  const prefixes = opts.prefixes || protonPrefixes([game.steamAppId, game.id], libs);
  if (!prefixes.length) prefixes.push(null); // not run yet: saves in the install folder still count
  for (const pfx of prefixes) sets.push({ raws: windows, tokens: protonTokens({ pfx, installDir: game.installDir, steamDir: opts.steamDir }) });
  return sets;
}

/**
 * @param {{name?, steamAppId?, id?, installDir?}} game
 * @param {object} [opts]  platform, home, documents, steamDir, ubisoftDir (Windows);
 *                         steamDirs, libraries, prefixes, env (Linux); fetch
 * @returns {Promise<{page: string|null, candidates: {path, files, bytes, newest}[]}>}
 */
async function findSaveFolders(game, opts = {}) {
  const doFetch = opts.fetch || globalThis.fetch;
  const page = await findPage(game, doFetch);
  if (!page) return { page: null, candidates: [] };
  const j = await wiki({ action: 'parse', page, prop: 'wikitext', redirects: '1' }, doFetch);
  const text = j && j.parse && j.parse.wikitext;
  return { page, candidates: typeof text === 'string' ? candidatesFor(text, game, opts) : [] };
}

/** The existing save folders a page's entries point to, newest first. */
function candidatesFor(text, game, opts = {}) {
  const caseless = (opts.platform || process.platform) === 'win32';
  const seen = new Set();
  const candidates = [];
  for (const { raws, tokens } of pathSets(text, game, opts)) {
    for (const raw of raws) {
      const p = expand(raw, tokens);
      if (!p) continue;
      for (const dir of resolveOnDisk(p)) {
        const key = caseless ? dir.toLowerCase() : dir;
        if (seen.has(key)) continue;
        seen.add(key);
        const st = folderStats(dir);
        if (st.files) candidates.push({ path: dir, ...st });
      }
    }
  }
  candidates.sort((a, b) => b.newest - a.newest);
  return candidates;
}

module.exports = { findSaveFolders, candidatesFor, parseSavePaths, expand, tokenMap, protonTokens, linuxTokens, resolveOnDisk, folderStats };
