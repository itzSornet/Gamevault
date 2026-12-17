'use strict';
// GameVault 2.1 - how a game is started on Linux (pure, no spawning).
//
// main.js asks planLinuxSpawn() what to run for a file on disk, and
// uriCommand()/desktopCommand() what to run for a launcher link or a
// .desktop entry; it then spawns the answer. Everything here takes its
// inputs as arguments (paths, a fake `exists`), so it is tested on any OS.
// Paths are joined with path.posix: these are always Linux paths.

const path = require('path').posix;

const RUNNERS = ['auto', 'native', 'wine', 'proton'];

// The folder Steam keeps its libraries in: the first parent of the Proton
// script that holds a "steamapps" folder. Works for
//   <Steam>/compatibilitytools.d/GE-Proton…/proton        -> <Steam>
//   <library>/steamapps/common/Proton - Experimental/proton -> <library>
//   <Flatpak Steam>/compatibilitytools.d/…/proton         -> <Flatpak Steam>
function steamRootFor(protonPath, exists) {
  let dir = path.dirname(String(protonPath || ''));
  while (dir && dir !== '/' && dir !== '.') {
    if (path.basename(dir) === 'steamapps') return path.dirname(dir);
    if (exists(path.join(dir, 'steamapps'))) return dir;
    dir = path.dirname(dir);
  }
  return '';
}

// "~/foo" -> "/home/me/foo"; anything else is kept as typed.
function expandHome(p, home) {
  const s = String(p || '').trim();
  if (s === '~') return home || s;
  if (s.startsWith('~/') && home) return path.join(home, s.slice(2));
  return s;
}

// A Proton prefix folder is <compatdata>/<id>/pfx; Proton wants <compatdata>/<id>.
function compatDataFromPrefix(prefix) {
  return path.basename(prefix) === 'pfx' ? path.dirname(prefix) : prefix;
}

// The prefix folder GameVault gives a game that runs through Proton when the
// game names none (the folder Proton calls STEAM_COMPAT_DATA_PATH; the Wine
// prefix proper is <it>/pfx).
//   a Steam game        Steam's own: <Steam>/steamapps/compatdata/<appid>
//   one GameVault set up there before 2.1 (compatdata/<gameId>): kept, saves live in it
//   anything else       ~/.local/share/gamevault/prefixes/<gameId>, like Heroic and Lutris
function defaultCompatRoot(o, steamRoot, exists) {
  if (o.steamAppId && steamRoot) return path.join(steamRoot, 'steamapps', 'compatdata', String(o.steamAppId));
  const legacy = steamRoot ? path.join(steamRoot, 'steamapps', 'compatdata', String(o.gameId)) : '';
  if (legacy && exists(legacy)) return legacy;
  return gamePrefixRoot(o.gameId, o.env, o.home);
}

// ~/.local/share/gamevault/prefixes/<gameId> (XDG_DATA_HOME respected)
function gamePrefixRoot(gameId, env, home) {
  const e = env || {};
  const data = e.XDG_DATA_HOME && e.XDG_DATA_HOME.startsWith('/') ? e.XDG_DATA_HOME : path.join(home || e.HOME || '', '.local', 'share');
  return path.join(data, 'gamevault', 'prefixes', String(gameId).replace(/[^A-Za-z0-9_-]/g, '_'));
}

// "DXVK_HUD=fps PROTON_ENABLE_WAYLAND=1 NAME=\"two words\"" -> { DXVK_HUD: 'fps', ... }
// Returns null when a part isn't KEY=VALUE.
function parseEnvLine(line) {
  const out = {};
  for (const part of splitArgs(String(line || ''))) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(part);
    if (!m) return null;
    out[m[1]] = m[2];
  }
  return out;
}

// What to run for a game file on Linux.
// o: { target, kind, runner ('native'|'wine'|'proton'), protonPath, winePrefix,
//      steamClientRoot, steamAppId, gameId, args, installDir, env, home, exists,
//      umu (path to umu-run, or ''), gameMode (path to gamemoderun, or ''),
//      mangoHud (bool), extraEnv ({ KEY: value }) }
// -> { cmd, argv, cwd, env, mkdir } (mkdir: a folder to create first, or '')
function planLinuxSpawn(o) {
  const exists = o.exists || (() => false);
  const baseEnv = o.env || {};
  const args = Array.isArray(o.args) ? o.args.map(String) : [];
  const cwd = o.installDir || path.dirname(o.target);
  const prefix = expandHome(o.winePrefix, o.home || baseEnv.HOME);
  const plan = { cmd: o.target, argv: args.slice(), cwd, env: baseEnv, mkdir: '' };

  if (o.runner === 'wine') {
    plan.cmd = 'wine';
    plan.argv = [o.target, ...args];
    if (prefix) plan.env = { ...baseEnv, WINEPREFIX: prefix };
  } else if (o.runner === 'proton') {
    const libRoot = o.protonPath ? steamRootFor(o.protonPath, exists) : '';
    // Proton wants the Steam client folder; a GE build sits inside it, but
    // Valve's Proton can sit in another library, so a known client wins.
    const client = o.steamClientRoot || libRoot;
    const compat = prefix ? compatDataFromPrefix(prefix) : defaultCompatRoot(o, client, exists);
    plan.mkdir = compat;
    if (o.umu) {
      // umu-launcher (what Heroic and Lutris use): Proton inside the Steam
      // Linux Runtime, with protonfixes for the game. Its WINEPREFIX is the
      // same folder Proton's STEAM_COMPAT_DATA_PATH is (umu links pfx -> .
      // when there is no pfx folder), so a prefix works with or without it.
      plan.cmd = o.umu;
      plan.argv = [o.target, ...args];
      plan.env = { ...baseEnv, WINEPREFIX: compat, GAMEID: o.steamAppId ? `umu-${o.steamAppId}` : 'umu-default' };
      // no Proton picked or found: umu downloads its own (UMU-Proton)
      if (o.protonPath) plan.env.PROTONPATH = path.dirname(o.protonPath);
      else delete plan.env.PROTONPATH;
    } else {
      plan.cmd = o.protonPath;
      plan.argv = ['run', o.target, ...args];
      plan.env = { ...baseEnv, STEAM_COMPAT_DATA_PATH: compat, STEAM_COMPAT_CLIENT_INSTALL_PATH: client || libRoot };
    }
    if (o.steamAppId) plan.env.SteamAppId = plan.env.SteamGameId = String(o.steamAppId);
  } else if (o.kind === 'script') {
    plan.cmd = '/bin/sh';
    plan.argv = [o.target, ...args];
  }
  return withExtras(plan, o);
}

// GameMode, MangoHud and the game's own environment variables, for every runner.
function withExtras(plan, o) {
  const extra = o.extraEnv && typeof o.extraEnv === 'object' ? o.extraEnv : null;
  if (o.mangoHud || (extra && Object.keys(extra).length)) {
    plan.env = { ...plan.env };
    if (o.mangoHud) plan.env.MANGOHUD = '1';
    if (extra) for (const [k, v] of Object.entries(extra)) plan.env[k] = String(v);
  }
  if (o.gameMode) {
    plan.argv = [plan.cmd, ...plan.argv];
    plan.cmd = o.gameMode;
  }
  return plan;
}

// Prefix tools for a game's prefix: the Wine settings window and Winetricks.
// Same env as the game, so they open the prefix the game runs in.
// tool: 'winecfg' | 'winetricks'. Returns a plan like planLinuxSpawn, or null.
function planPrefixTool(tool, o) {
  if (tool !== 'winecfg' && tool !== 'winetricks') return null;
  if (o.runner === 'proton' && o.umu) {
    // umu runs "winetricks" itself (with Proton's wine); winecfg runs as a program
    const p = planLinuxSpawn({ ...o, target: tool, args: [], gameMode: '', mangoHud: false });
    p.cwd = o.home || p.cwd;
    return p;
  }
  if (o.runner === 'proton') {
    if (tool === 'winetricks') return null; // needs umu or Wine
    const p = planLinuxSpawn({ ...o, target: 'winecfg', args: [], gameMode: '', mangoHud: false });
    p.cwd = o.home || p.cwd;
    return p;
  }
  // Wine
  const prefix = expandHome(o.winePrefix, o.home || (o.env || {}).HOME);
  const env = prefix ? { ...(o.env || {}), WINEPREFIX: prefix } : (o.env || {});
  return tool === 'winecfg'
    ? { cmd: 'winecfg', argv: [], cwd: o.home || '/', env, mkdir: '' }
    : { cmd: 'winetricks', argv: [], cwd: o.home || '/', env, mkdir: '' };
}

// Launcher links (lutris:rungameid/3, heroic://launch/gog/123, bottles:run/…)
// go to the desktop's handler for that scheme, like a click in a browser.
function uriCommand(uri) {
  return { cmd: 'xdg-open', argv: [String(uri)] };
}

// "lutris:rungameid/3" -> "lutris". With no handler for a scheme, xdg-open
// hands the link to a web browser and still reports success, so main.js asks
// `xdg-mime query default x-scheme-handler/<scheme>` first.
function uriScheme(uri) {
  const m = String(uri || '').trim().match(/^([a-z][a-z0-9+.-]*):/i);
  return m ? m[1].toLowerCase() : '';
}

// A .desktop entry runs the way the desktop runs it (its Exec, Path, env and
// Terminal keys all apply). `gio launch` takes the file; gtk-launch only takes
// a desktop ID it can find in the XDG data folders.
function desktopCommand(file, hasCommand) {
  if (hasCommand('gio')) return { cmd: 'gio', argv: ['launch', file] };
  if (hasCommand('gtk-launch')) return { cmd: 'gtk-launch', argv: [path.basename(file).replace(/\.desktop$/i, '')] };
  return null;
}

function isDesktopFile(p) {
  return /\.desktop$/i.test(String(p || ''));
}

// Lutris names its runners its own way; only these map to ours.
function runnerFromLutris(name) {
  const r = String(name || '').toLowerCase();
  if (r === 'wine') return 'wine';
  if (r === 'linux') return 'native';
  return '';
}

// Argument text (a Lutris "args:" line) -> argv, honouring quotes.
function splitArgs(line) {
  const out = [];
  let cur = '';
  let quote = '';
  let started = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = '';
      else if (ch === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    else if (/\s/.test(ch)) { if (started) { out.push(cur); cur = ''; started = false; } continue; }
    else if (ch === '\\' && i + 1 < line.length) cur += line[++i];
    else cur += ch;
    started = true;
  }
  if (started) out.push(cur);
  return out;
}

// The launch fields an import candidate brings with it, in the shape a game
// keeps them: { launchTarget, launchArgs, runner, winePrefix }. Sources say
// this in different ways (see linux-desktop.js and importers.js).
function launchFieldsFromCandidate(c) {
  const out = {};
  if (!c || typeof c !== 'object') return out;
  if (c.launchTarget) out.launchTarget = String(c.launchTarget);

  const launcher = typeof c.launcher === 'string' ? c.launcher : '';
  // a .desktop entry starts through itself (sourceId "desktop:<file>")
  if (!out.launchTarget && launcher === 'desktop' && /^desktop:/.test(String(c.sourceId || ''))) {
    out.launchTarget = String(c.sourceId).slice('desktop:'.length);
  }
  // a Wine-prefix game names its prefix as its launcher
  if (launcher.startsWith('/')) {
    out.winePrefix = launcher;
    out.runner = 'wine';
  }
  if (c.winePrefix) out.winePrefix = String(c.winePrefix);

  const runner = RUNNERS.includes(c.runner) ? c.runner : runnerFromLutris(c.runner);
  if (runner && runner !== 'auto') out.runner = runner;

  const args = Array.isArray(c.args) ? c.args.map(String) : (typeof c.args === 'string' ? splitArgs(c.args) : []);
  if (args.length) out.launchArgs = args;
  return out;
}

module.exports = {
  RUNNERS,
  steamRootFor,
  expandHome,
  compatDataFromPrefix,
  planLinuxSpawn,
  planPrefixTool,
  gamePrefixRoot,
  defaultCompatRoot,
  parseEnvLine,
  uriCommand,
  uriScheme,
  desktopCommand,
  isDesktopFile,
  runnerFromLutris,
  splitArgs,
  launchFieldsFromCandidate,
};
