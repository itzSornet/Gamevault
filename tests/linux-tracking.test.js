'use strict';

// Linux playtime tracking: which processes count as the game, and how Steam
// tells us what it is running. Everything runs on fixtures, so these pass on
// Windows too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const platform = require('../src/backend/platform.js');
const lp = require('../src/backend/linux-procs.js');

const proc = (pid, comm, exeBase, cmdTokens, ppid) => ({ pid, comm, exeBase, cmdTokens, ppid });

// What `ps` shows for a Proton game (Elden Ring, AppId 1245620).
const PROTON_TREE = [
  proc(100, 'reaper', 'reaper', ['/home/u/.local/share/Steam/ubuntu12_32/reaper', 'SteamLaunch', 'AppId=1245620', '--',
    '/home/u/.local/share/Steam/ubuntu12_32/steam-launch-wrapper', '--',
    '/mnt/steam/SteamLibrary/steamapps/common/SteamLinuxRuntime_sniper/_v2-entry-point', '--verb=waitforexitandrun', '--',
    '/mnt/steam/SteamLibrary/steamapps/common/Proton - Experimental/proton', 'waitforexitandrun',
    '/mnt/steam/SteamLibrary/steamapps/common/ELDEN RING/Game/start_protected_game.exe'], 1),
  proc(101, 'steam-launch-wr', 'steam-launch-wrapper', ['/home/u/.local/share/Steam/ubuntu12_32/steam-launch-wrapper', '--',
    '/mnt/steam/SteamLibrary/steamapps/common/ELDEN RING/Game/eldenring.exe'], 100),
  proc(102, 'pressure-vessel', 'pressure-vessel-adverb', ['pressure-vessel-adverb', '--', 'python3', 'proton', 'run', 'eldenring.exe'], 101),
  proc(103, 'python3', 'python3.12', ['python3', '/mnt/steam/SteamLibrary/steamapps/common/Proton - Experimental/proton',
    'waitforexitandrun', '/mnt/steam/SteamLibrary/steamapps/common/ELDEN RING/Game/eldenring.exe'], 102),
  proc(104, 'wineserver', 'wineserver', ['/files/bin/wineserver'], 103),
  proc(105, 'eldenring.exe', 'wine64-preloader', ['Z:\\mnt\\steam\\SteamLibrary\\steamapps\\common\\ELDEN RING\\Game\\eldenring.exe'], 103),
  proc(106, 'services.exe', 'wine64-preloader', ['C:\\windows\\system32\\services.exe'], 104),
];

test('Wine/Proton: argv[0] naming Game.exe is the game', () => {
  const game = PROTON_TREE.find((p) => p.pid === 105);
  assert.equal(platform.matchesGameProcess(game, ['eldenring.exe']), true);
  // case and slash style don't matter
  assert.equal(platform.matchesGameProcess(proc(1, '', 'wine64-preloader', ['c:/Games/Foo/FOO.EXE']), ['foo.exe']), true);
  // the kernel cuts comm at 15 characters
  assert.equal(platform.matchesGameProcess(proc(2, 'Cyberpunk2077.e', 'wine64-preloader', []), ['cyberpunk2077.exe']), true);
});

test('wrappers that only carry the game path as an argument never match', () => {
  const hits = PROTON_TREE.filter((p) => platform.matchesGameProcess(p, ['eldenring.exe', 'start_protected_game.exe'])).map((p) => p.pid);
  assert.deepEqual(hits, [105]);
  // `proton run Game.exe`, `wine Game.exe`, `bash start.sh`
  assert.equal(platform.matchesGameProcess(proc(3, 'python3', 'python3', ['python3', 'proton', 'run', 'Game.exe']), ['game.exe']), false);
  assert.equal(platform.matchesGameProcess(proc(4, 'wine', 'wine', ['wine', '/games/Game.exe']), ['game.exe']), false);
  assert.equal(platform.matchesGameProcess(proc(5, 'bash', 'bash', ['bash', './start.sh']), ['start.sh']), false);
  // a script run directly has the script's name as comm
  assert.equal(platform.matchesGameProcess(proc(6, 'start.sh', 'bash', ['/bin/bash', './start.sh']), ['start.sh']), true);
  // native game by its own executable
  assert.equal(platform.matchesGameProcess(proc(7, 'Game.x86_64', 'Game.x86_64', ['./Game.x86_64', '-screen-fullscreen']), ['game.x86_64']), true);
});

test('Linux runtimes and wrappers are generic, never a game of their own', () => {
  for (const n of ['wine', 'wineserver', 'wine64-preloader', 'reaper', 'pressure-vessel-adverb', 'pressure-vessel-wrap',
    'steam-runtime-launcher-service', 'gamescope', 'python3', 'python3.12', 'java', 'sh', 'bash']) {
    assert.equal(platform.isGenericProcessName(n), true, n);
  }
  for (const n of ['eldenring.exe', 'game.x86_64', 'retroarch', 'wallpaper64.exe']) {
    assert.equal(platform.isGenericProcessName(n), false, n);
  }
});

test("reaper's AppId is read from its own arguments", () => {
  assert.equal(lp.reaperAppId(PROTON_TREE[0]), 1245620);
  assert.deepEqual([...lp.reaperAppIds(PROTON_TREE)], ['1245620']);
  // not a reaper, or AppId only after "--" (the game's own arguments)
  assert.equal(lp.reaperAppId(proc(8, 'game', 'game', ['game', 'SteamLaunch', 'AppId=10'])), 0);
  assert.equal(lp.reaperAppId(proc(9, 'reaper', 'reaper', ['reaper', 'SteamLaunch', '--', 'game', 'AppId=10'])), 0);
  assert.equal(lp.reaperAppId(proc(10, 'reaper', 'reaper', ['reaper', 'AppId=10'])), 0);
  // two games at once
  const two = [PROTON_TREE[0], proc(11, 'reaper', 'reaper', ['/s/reaper', 'SteamLaunch', 'AppId=1118310', '--', 'x'])];
  assert.deepEqual([...lp.reaperAppIds(two)].sort(), ['1118310', '1245620']);
});

test('Stop reaches everything under the reaper', () => {
  const pids = lp.descendantPids(PROTON_TREE, [100]).sort((a, b) => a - b);
  assert.deepEqual(pids, [100, 101, 102, 103, 104, 105, 106]);
  assert.equal(lp.parseStatPpid('105 (eldenring.exe) S 103 105 100 0 -1'), 103);
  // comm with spaces and parentheses
  assert.equal(lp.parseStatPpid('7 (Web Content (x)) R 42 7 7 0'), 42);
});

const REGISTRY = `"Registry"
{
\t"HKLM"
\t{
\t\t"Software" { "Valve" { "Steam" { "SteamPID"\t\t"83656" "RunningAppID" "999" } } }
\t}
\t"HKCU"
\t{
\t\t"Software"
\t\t{
\t\t\t"Valve"
\t\t\t{
\t\t\t\t"Steam"
\t\t\t\t{
\t\t\t\t\t"language"\t\t"english"
\t\t\t\t\t"SourceModInstallPath"\t\t"/mnt/steam/Steam/steamapps\\\\sourcemods"
\t\t\t\t\t"RunningAppID"\t\t"1245620"
\t\t\t\t\t"apps"
\t\t\t\t\t{
\t\t\t\t\t\t"440" { "Running" "0" "RunningAppID" "440" }
\t\t\t\t\t}
\t\t\t\t}
\t\t\t}
\t\t}
\t}
}`;

test('registry.vdf: RunningAppID under HKCU\\Software\\Valve\\Steam', () => {
  assert.equal(lp.parseRegistryRunningAppId(REGISTRY), 1245620);
  assert.equal(lp.parseRegistryRunningAppId(REGISTRY.replace('"1245620"', '"0"')), 0);
  // Steam not running a game: the key is missing
  assert.equal(lp.parseRegistryRunningAppId('"Registry" { "HKCU" { "Software" { "Valve" { "Steam" { "language" "english" } } } } }'), 0);
  assert.equal(lp.parseRegistryRunningAppId(''), 0);
});

test('registry.vdf: native and Flatpak Steam are both read', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-steamreg-'));
  try {
    const [native, flatpak] = lp.steamRegistryPaths(home);
    assert.equal(native, path.join(home, '.steam', 'registry.vdf'));
    assert.equal(flatpak, path.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.steam', 'registry.vdf'));
    assert.deepEqual([...(await lp.registryRunningAppIds(home))], []);
    fs.mkdirSync(path.dirname(flatpak), { recursive: true });
    fs.writeFileSync(flatpak, REGISTRY);
    assert.deepEqual([...(await lp.registryRunningAppIds(home))], ['1245620']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('/proc snapshot is read asynchronously from a fixture tree', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-proc-'));
  try {
    const add = (pid, comm, argv, stat) => {
      const d = path.join(root, String(pid));
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'comm'), comm + '\n');
      fs.writeFileSync(path.join(d, 'cmdline'), argv.join('\0') + '\0');
      fs.writeFileSync(path.join(d, 'stat'), stat);
    };
    add(100, 'reaper', ['/s/reaper', 'SteamLaunch', 'AppId=570', '--', 'x'], '100 (reaper) S 1 100 100');
    add(105, 'eldenring.exe', ['Z:\\g\\eldenring.exe'], '105 (eldenring.exe) S 100 105 100');
    fs.mkdirSync(path.join(root, 'self'));
    const procs = await lp.readLinuxProcessesAsync({ root, skipPid: -1, withParents: true });
    procs.sort((a, b) => a.pid - b.pid);
    assert.deepEqual(procs.map((p) => [p.pid, p.comm, p.ppid]), [[100, 'reaper', 1], [105, 'eldenring.exe', 100]]);
    assert.deepEqual([...lp.reaperAppIds(procs)], ['570']);
    assert.equal(platform.matchesGameProcess(procs[1], ['eldenring.exe']), true);
    assert.deepEqual(await lp.readLinuxProcessesAsync({ root: path.join(root, 'missing') }), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
