'use strict';

// Linux process snapshot and "what is Steam running?" for the tracker.
//
// Everything here reads /proc and Steam's registry.vdf asynchronously, so a
// poll never blocks the main thread. The parsers take plain text/objects so
// tests can feed them fixtures on any OS.

const fs = require('fs');
const path = require('path');
const os = require('os');

// One process: { pid, comm, exeBase, cmdTokens }.
//   comm      — kernel task name (at most 15 characters)
//   exeBase   — basename of the /proc/<pid>/exe link
//   cmdTokens — argv, split on NUL
//   ppid      — parent PID, only with { withParents: true }
async function readProc(root, pid, withParents) {
  const base = root + '/' + pid;
  const [comm, exe, cmdline, stat] = await Promise.all([
    fs.promises.readFile(base + '/comm', 'utf-8').catch(() => ''),
    fs.promises.readlink(base + '/exe').catch(() => ''),
    fs.promises.readFile(base + '/cmdline', 'utf-8').catch(() => ''),
    withParents ? fs.promises.readFile(base + '/stat', 'utf-8').catch(() => '') : '',
  ]);
  const proc = {
    pid: Number(pid),
    comm: String(comm).trim(),
    // a deleted binary shows as "/path/game (deleted)"
    exeBase: exe ? path.basename(String(exe).replace(/ \(deleted\)$/, '')) : '',
    cmdTokens: String(cmdline).split('\0').filter(Boolean),
  };
  if (withParents) proc.ppid = parseStatPpid(stat);
  return proc.comm || proc.exeBase || proc.cmdTokens.length ? proc : null;
}

// Every process on the system except our own, read in batches so a few
// thousand PIDs don't open thousands of files at once.
async function readLinuxProcessesAsync(opts) {
  const root = (opts && opts.root) || '/proc';
  const skip = (opts && opts.skipPid) || process.pid;
  const withParents = !!(opts && opts.withParents);
  let entries;
  try { entries = await fs.promises.readdir(root); } catch (_) { return []; }
  const pids = entries.filter((e) => /^\d+$/.test(e) && Number(e) !== skip);
  const out = [];
  const BATCH = 64;
  for (let i = 0; i < pids.length; i += BATCH) {
    const got = await Promise.all(pids.slice(i, i + BATCH).map((p) => readProc(root, p, withParents).catch(() => null)));
    for (const p of got) if (p) out.push(p);
  }
  return out;
}

// /proc/<pid>/stat -> ppid. comm sits in parentheses and may itself contain
// spaces or ')', so fields are counted from the last ')'.
function parseStatPpid(text) {
  const s = String(text || '');
  const close = s.lastIndexOf(')');
  if (close < 0) return 0;
  const fields = s.slice(close + 1).trim().split(/\s+/);
  return Number(fields[1]) || 0; // state, ppid, ...
}

// PIDs of `roots` and everything below them in the process tree.
function descendantPids(procs, roots) {
  const children = new Map();
  for (const p of procs || []) {
    if (!p.ppid) continue;
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p.pid);
  }
  const out = new Set();
  const stack = [...roots];
  while (stack.length) {
    const pid = stack.pop();
    if (out.has(pid)) continue;
    out.add(pid);
    for (const c of children.get(pid) || []) stack.push(c);
  }
  return [...out];
}

// Steam starts every game as
//   reaper SteamLaunch AppId=<id> -- <steam-launch-wrapper> -- <game or proton> ...
// The AppId belongs to the reaper's own arguments, before the first "--".
function reaperAppId(proc) {
  if (!proc || !Array.isArray(proc.cmdTokens) || !proc.cmdTokens.length) return 0;
  const argv0 = String(proc.cmdTokens[0]).split(/[\\/]/).pop().toLowerCase();
  const isReaper = argv0 === 'reaper' || String(proc.comm || '').toLowerCase() === 'reaper'
    || String(proc.exeBase || '').toLowerCase() === 'reaper';
  if (!isReaper) return 0;
  let launch = false;
  for (const tok of proc.cmdTokens.slice(1)) {
    if (tok === '--') break;
    if (tok === 'SteamLaunch') { launch = true; continue; }
    const m = /^AppId=(\d+)$/i.exec(tok);
    if (m && launch) return Number(m[1]) || 0;
  }
  return 0;
}

// AppIds Steam is running right now, from its reaper processes.
function reaperAppIds(procs) {
  const ids = new Set();
  for (const p of procs || []) {
    const id = reaperAppId(p);
    if (id) ids.add(String(id));
  }
  return ids;
}

// registry.vdf text -> HKCU\Software\Valve\Steam\RunningAppID (0 = none).
// Only the value inside that key counts; apps\<id> blocks hold other fields.
function parseRegistryRunningAppId(text) {
  const src = String(text || '');
  const re = /"([^"]*)"|([{}])/g;
  const stack = [];
  let pendingKey = null;
  let m;
  while ((m = re.exec(src))) {
    if (m[2] === '{') { stack.push(pendingKey == null ? '' : pendingKey.toLowerCase()); pendingKey = null; continue; }
    if (m[2] === '}') { stack.pop(); pendingKey = null; continue; }
    const s = m[1];
    if (pendingKey == null) { pendingKey = s; continue; }
    // a key/value pair
    const at = stack.join('/');
    if (pendingKey.toLowerCase() === 'runningappid' && /(^|\/)hkcu\/software\/valve\/steam$/.test(at)) {
      return Number(s) || 0;
    }
    pendingKey = null;
  }
  return 0;
}

// Where Steam keeps registry.vdf: native, then Flatpak.
function steamRegistryPaths(home) {
  const h = home || os.homedir();
  return [
    path.join(h, '.steam', 'registry.vdf'),
    path.join(h, '.var', 'app', 'com.valvesoftware.Steam', '.steam', 'registry.vdf'),
  ];
}

// RunningAppIDs from every registry.vdf found (native and Flatpak Steam can
// both be installed). Missing files are skipped.
async function registryRunningAppIds(home) {
  const ids = new Set();
  for (const file of steamRegistryPaths(home)) {
    try {
      const id = parseRegistryRunningAppId(await fs.promises.readFile(file, 'utf-8'));
      if (id) ids.add(String(id));
    } catch (_) {}
  }
  return ids;
}

module.exports = {
  readLinuxProcessesAsync,
  parseStatPpid,
  descendantPids,
  reaperAppId,
  reaperAppIds,
  parseRegistryRunningAppId,
  steamRegistryPaths,
  registryRunningAppIds,
};
