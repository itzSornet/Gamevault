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

// What to run for a game file on Linux.
// o: { target, kind, runner ('native'|'wine'|'proton'), protonPath, winePrefix,
//      steamClientRoot, steamAppId, gameId, args, installDir, env, home, exists }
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
    return plan;
  }

  if (o.runner === 'proton') {
    const libRoot = steamRootFor(o.protonPath, exists);
    // Proton wants the Steam client folder; a GE build sits inside it, but
    // Valve's Proton can sit in another library, so a known client wins.
    const client = o.steamClientRoot || libRoot;
    const compat = prefix
      ? compatDataFromPrefix(prefix)
      : path.join(client || libRoot, 'steamapps', 'compatdata', String(o.steamAppId || o.gameId));
    plan.cmd = o.protonPath;
    plan.argv = ['run', o.target, ...args];
    plan.env = { ...baseEnv, STEAM_COMPAT_DATA_PATH: compat, STEAM_COMPAT_CLIENT_INSTALL_PATH: client || libRoot };
    if (o.steamAppId) plan.env.SteamAppId = plan.env.SteamGameId = String(o.steamAppId);
    plan.mkdir = compat;
    return plan;
  }

  if (o.kind === 'script') {
    plan.cmd = '/bin/sh';
    plan.argv = [o.target, ...args];
  }
  return plan;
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
  uriCommand,
  uriScheme,
  desktopCommand,
  isDesktopFile,
  runnerFromLutris,
  splitArgs,
  launchFieldsFromCandidate,
};
