const test = require('node:test');
const assert = require('node:assert/strict');

const platform = require('../src/backend/platform.js');
const plan = require('../src/backend/launch-plan.js');
const L = require('../src/backend/sources/launchers.js');

// A fake filesystem keyed by Linux paths, so these run the same on Windows.
// files: { '/path': 'content' }; folders are implied by the files in them.
// links: { '/link': '/target' } are followed by realpathSync.
function fakeFs(files, links = {}) {
  const real = (p) => {
    for (const [from, to] of Object.entries(links)) {
      if (p === from || p.startsWith(from + '/')) return to + p.slice(from.length);
    }
    return p;
  };
  const all = Object.keys(files);
  const isDir = (p) => all.some((f) => f.startsWith(real(p).replace(/\/$/, '') + '/'));
  return {
    existsSync: (p) => Object.prototype.hasOwnProperty.call(files, real(p)) || isDir(p),
    readFileSync: (p) => {
      const key = real(p);
      if (!Object.prototype.hasOwnProperty.call(files, key)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files[key];
    },
    readdirSync: (p) => {
      const dir = real(p).replace(/\/$/, '') + '/';
      const names = new Set(all.filter((f) => f.startsWith(dir)).map((f) => f.slice(dir.length).split('/')[0]));
      if (!names.size) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return [...names];
    },
    realpathSync: (p) => real(p),
  };
}

const HOME = '/home/me';
const NONE = { systemDirs: [] };

// ---------------------------------------------------------------- findProton

test('findProton: nothing installed gives an empty answer', () => {
  assert.equal(platform.findProton(HOME, fakeFs({}), NONE), '');
  assert.deepEqual(platform.findProtons(HOME, fakeFs({}), NONE), []);
});

test('findProton: Experimental in a second library from libraryfolders.vdf (Steam on another drive)', () => {
  const fs = fakeFs({
    '/mnt/steam/Steam/steam.sh': '',
    '/mnt/steam/Steam/steamapps/libraryfolders.vdf':
      '"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"/mnt/steam/Steam"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"/mnt/steam/SteamLibrary"\n\t}\n}\n',
    '/mnt/steam/SteamLibrary/steamapps/common/Proton - Experimental/proton': '',
    '/mnt/steam/SteamLibrary/steamapps/common/Proton 9.0 (Beta)/proton': '',
  }, { [`${HOME}/.local/share/Steam`]: '/mnt/steam/Steam', [`${HOME}/.steam/steam`]: '/mnt/steam/Steam' });
  assert.deepEqual(platform.findProtons(HOME, fs, NONE), [
    '/mnt/steam/SteamLibrary/steamapps/common/Proton - Experimental/proton',
    '/mnt/steam/SteamLibrary/steamapps/common/Proton 9.0 (Beta)/proton',
  ]);
  assert.equal(platform.findSteamClientRoot(HOME, fs), '/mnt/steam/Steam');
});

test('findProton: GE builds in compatibilitytools.d, newest first, one entry per real folder', () => {
  const fs = fakeFs({
    '/mnt/steam/Steam/compatibilitytools.d/GE-Proton9-27/proton': '',
    '/mnt/steam/Steam/compatibilitytools.d/GE-Proton10-4/proton': '',
    '/mnt/steam/Steam/compatibilitytools.d/broken-tool/readme.txt': '',
  }, { [`${HOME}/.steam/steam`]: '/mnt/steam/Steam', [`${HOME}/.steam/root`]: '/mnt/steam/Steam', [`${HOME}/.local/share/Steam`]: '/mnt/steam/Steam' });
  assert.deepEqual(platform.findProtons(HOME, fs, NONE), [
    `${HOME}/.steam/steam/compatibilitytools.d/GE-Proton10-4/proton`,
    `${HOME}/.steam/steam/compatibilitytools.d/GE-Proton9-27/proton`,
  ]);
});

test('findProton: Flatpak Steam, and system compatibility tools', () => {
  const flat = `${HOME}/.var/app/com.valvesoftware.Steam/.local/share/Steam`;
  const fs = fakeFs({
    [`${flat}/steamapps/common/Proton 8.0/proton`]: '',
    [`${flat}/compatibilitytools.d/GE-Proton10-1/proton`]: '',
    '/usr/share/steam/compatibilitytools.d/proton-cachyos/proton': '',
  });
  assert.deepEqual(platform.findProtons(HOME, fs, { systemDirs: ['/usr/share/steam/compatibilitytools.d'] }), [
    '/usr/share/steam/compatibilitytools.d/proton-cachyos/proton',
    `${flat}/compatibilitytools.d/GE-Proton10-1/proton`,
    `${flat}/steamapps/common/Proton 8.0/proton`,
  ]);
  assert.equal(platform.findProton(HOME, fs, NONE), `${flat}/compatibilitytools.d/GE-Proton10-1/proton`);
});

test('parseLibraryFolders reads every path, escaped or not', () => {
  assert.deepEqual(platform.parseLibraryFolders('"path" "/a"\n"PATH"\t"/b c"\n"label" ""'), ['/a', '/b c']);
  assert.deepEqual(platform.parseLibraryFolders(''), []);
});

// ---------------------------------------------------------------- Proton root

test('steamRootFor walks up to the folder that holds steamapps', () => {
  const fs = fakeFs({ '/mnt/steam/Steam/steamapps/libraryfolders.vdf': '' });
  assert.equal(plan.steamRootFor('/mnt/steam/Steam/compatibilitytools.d/GE-Proton10-4/proton', fs.existsSync), '/mnt/steam/Steam');
  assert.equal(plan.steamRootFor('/mnt/lib/steamapps/common/Proton - Experimental/proton', () => false), '/mnt/lib');
  assert.equal(plan.steamRootFor('/opt/proton/proton', () => false), '');
});

test('planLinuxSpawn: GE Proton gets the Steam folder, not the drive above it', () => {
  const fs = fakeFs({ '/mnt/steam/Steam/steamapps/libraryfolders.vdf': '' });
  const p = plan.planLinuxSpawn({
    target: '/games/x/x.exe', kind: 'pe', runner: 'proton',
    protonPath: '/mnt/steam/Steam/compatibilitytools.d/GE-Proton10-4/proton',
    gameId: 'g1', args: ['-dx11'], env: { HOME }, exists: fs.existsSync,
  });
  assert.equal(p.cmd, '/mnt/steam/Steam/compatibilitytools.d/GE-Proton10-4/proton');
  assert.deepEqual(p.argv, ['run', '/games/x/x.exe', '-dx11']);
  assert.equal(p.env.STEAM_COMPAT_CLIENT_INSTALL_PATH, '/mnt/steam/Steam');
  // a non-Steam game gets its own prefix in GameVault's folder, not in Steam's
  assert.equal(p.env.STEAM_COMPAT_DATA_PATH, `${HOME}/.local/share/gamevault/prefixes/g1`);
  assert.equal(p.mkdir, p.env.STEAM_COMPAT_DATA_PATH);
  assert.equal(p.cwd, '/games/x');
});

test('planLinuxSpawn: a prefix GameVault made in Steam\'s compatdata before 2.1 is kept', () => {
  const fs = fakeFs({ '/s/steamapps/compatdata/g1/pfx/drive_c/x': '' });
  const p = plan.planLinuxSpawn({ target: '/g/a.exe', kind: 'pe', runner: 'proton', protonPath: '/s/compatibilitytools.d/GE/proton', steamClientRoot: '/s', gameId: 'g1', env: { HOME }, exists: fs.existsSync });
  assert.equal(p.env.STEAM_COMPAT_DATA_PATH, '/s/steamapps/compatdata/g1');
});

test('planLinuxSpawn: with umu-run, Proton runs in the Steam runtime with protonfixes', () => {
  const steam = plan.planLinuxSpawn({ target: '/g/a.exe', kind: 'pe', runner: 'proton', umu: '/usr/bin/umu-run', protonPath: '/s/compatibilitytools.d/GE/proton', steamClientRoot: '/s', steamAppId: 4242, gameId: 'x', args: ['-dx11'], env: { HOME, PROTONPATH: 'stale' } });
  assert.equal(steam.cmd, '/usr/bin/umu-run');
  assert.deepEqual(steam.argv, ['/g/a.exe', '-dx11']);
  assert.equal(steam.env.WINEPREFIX, '/s/steamapps/compatdata/4242');
  assert.equal(steam.env.GAMEID, 'umu-4242');
  assert.equal(steam.env.PROTONPATH, '/s/compatibilitytools.d/GE');
  assert.equal(steam.env.STEAM_COMPAT_DATA_PATH, undefined);
  // nothing found: umu picks (downloads) its own Proton
  const any = plan.planLinuxSpawn({ target: '/g/a.exe', kind: 'pe', runner: 'proton', umu: 'umu-run', gameId: 'y', env: { HOME, PROTONPATH: 'stale' }, home: HOME });
  assert.equal(any.env.GAMEID, 'umu-default');
  assert.equal(any.env.PROTONPATH, undefined);
  assert.equal(any.env.WINEPREFIX, `${HOME}/.local/share/gamevault/prefixes/y`);
  assert.equal(any.mkdir, any.env.WINEPREFIX);
});

test('planLinuxSpawn: GameMode wraps the command, MangoHud and the game\'s env go in', () => {
  const p = plan.planLinuxSpawn({ target: '/g/a.exe', kind: 'pe', runner: 'proton', umu: 'umu-run', gameId: 'y', env: { HOME, A: '1' }, gameMode: '/usr/bin/gamemoderun', mangoHud: true, extraEnv: { DXVK_HUD: 'fps', A: '2' } });
  assert.equal(p.cmd, '/usr/bin/gamemoderun');
  assert.deepEqual(p.argv, ['umu-run', '/g/a.exe']);
  assert.equal(p.env.MANGOHUD, '1');
  assert.equal(p.env.DXVK_HUD, 'fps');
  assert.equal(p.env.A, '2');
  const n = plan.planLinuxSpawn({ target: '/g/run.sh', kind: 'script', runner: 'native', gameMode: 'gamemoderun' });
  assert.deepEqual([n.cmd, ...n.argv], ['gamemoderun', '/bin/sh', '/g/run.sh']);
});

test('parseEnvLine reads KEY=VALUE pairs and refuses anything else', () => {
  assert.deepEqual(plan.parseEnvLine('DXVK_HUD=fps PROTON_ENABLE_WAYLAND=1 NAME="two words"'), { DXVK_HUD: 'fps', PROTON_ENABLE_WAYLAND: '1', NAME: 'two words' });
  assert.deepEqual(plan.parseEnvLine(''), {});
  assert.equal(plan.parseEnvLine('fps'), null);
  assert.equal(plan.parseEnvLine('1A=x'), null);
});

test('planPrefixTool: Wine settings and Winetricks open the game\'s own prefix', () => {
  const base = { kind: 'pe', runner: 'proton', umu: 'umu-run', gameId: 'y', env: { HOME }, home: HOME, gameMode: 'gamemoderun', mangoHud: true };
  const cfg = plan.planPrefixTool('winecfg', base);
  assert.deepEqual([cfg.cmd, ...cfg.argv], ['umu-run', 'winecfg']);
  assert.equal(cfg.env.WINEPREFIX, `${HOME}/.local/share/gamevault/prefixes/y`);
  assert.equal(cfg.env.MANGOHUD, undefined);
  assert.deepEqual([plan.planPrefixTool('winetricks', base).cmd, ...plan.planPrefixTool('winetricks', base).argv], ['umu-run', 'winetricks']);
  assert.equal(plan.planPrefixTool('winetricks', { ...base, umu: '', protonPath: '/s/p/proton' }), null);
  const wine = plan.planPrefixTool('winetricks', { runner: 'wine', winePrefix: '~/.wine-x', home: HOME, env: { HOME } });
  assert.equal(wine.cmd, 'winetricks');
  assert.equal(wine.env.WINEPREFIX, `${HOME}/.wine-x`);
  assert.equal(plan.planPrefixTool('rm', base), null);
});

test('planLinuxSpawn: Proton in a second library uses the Steam client folder', () => {
  const p = plan.planLinuxSpawn({
    target: '/g/a.exe', kind: 'pe', runner: 'proton', steamClientRoot: '/mnt/steam/Steam',
    protonPath: '/mnt/steam/SteamLibrary/steamapps/common/Proton - Experimental/proton', steamAppId: 4242, gameId: 'x',
  });
  assert.equal(p.env.STEAM_COMPAT_CLIENT_INSTALL_PATH, '/mnt/steam/Steam');
  assert.equal(p.env.STEAM_COMPAT_DATA_PATH, '/mnt/steam/Steam/steamapps/compatdata/4242');
  assert.equal(p.env.SteamAppId, '4242');
});

test('planLinuxSpawn: a Proton game with its own prefix keeps it (…/pfx means its parent)', () => {
  const p = plan.planLinuxSpawn({ target: '/g/a.exe', kind: 'pe', runner: 'proton', protonPath: '/s/compatibilitytools.d/GE/proton', steamClientRoot: '/s', winePrefix: '~/Games/a/pfx', home: HOME, gameId: 'x' });
  assert.equal(p.env.STEAM_COMPAT_DATA_PATH, `${HOME}/Games/a`);
});

test('planLinuxSpawn: Wine gets WINEPREFIX; native and scripts run as they are', () => {
  const wine = plan.planLinuxSpawn({ target: '/p/drive_c/G/g.exe', kind: 'pe', runner: 'wine', winePrefix: '/p', env: { HOME, KEEP: '1' } });
  assert.equal(wine.cmd, 'wine');
  assert.deepEqual(wine.argv, ['/p/drive_c/G/g.exe']);
  assert.equal(wine.env.WINEPREFIX, '/p');
  assert.equal(wine.env.KEEP, '1');
  const plain = plan.planLinuxSpawn({ target: '/g/a.exe', kind: 'pe', runner: 'wine', env: { HOME } });
  assert.equal(plain.env.WINEPREFIX, undefined);
  const native = plan.planLinuxSpawn({ target: '/g/game.x86_64', kind: 'elf', runner: 'native', args: ['-a'], installDir: '/g' });
  assert.equal(native.cmd, '/g/game.x86_64');
  assert.deepEqual(native.argv, ['-a']);
  const sh = plan.planLinuxSpawn({ target: '/g/start.sh', kind: 'script', runner: 'native' });
  assert.equal(sh.cmd, '/bin/sh');
  assert.deepEqual(sh.argv, ['/g/start.sh']);
});

// ---------------------------------------------------------------- pickRunner

test('pickRunner: Windows .exe goes to Proton, then Wine; a prefix prefers Wine', () => {
  const linux = (ctx) => ({ platform: 'linux', ...ctx });
  assert.equal(platform.pickRunner('auto', linux({ kind: 'pe', hasProton: true, hasWine: true })), 'proton');
  assert.equal(platform.pickRunner('auto', linux({ kind: 'pe', hasWine: true })), 'wine');
  assert.equal(platform.pickRunner('auto', linux({ kind: 'pe' })), 'unavailable');
  assert.equal(platform.pickRunner('auto', linux({ kind: 'pe', hasProton: true, hasWine: true, hasWinePrefix: true })), 'wine');
  assert.equal(platform.pickRunner('auto', linux({ kind: 'pe', hasProton: true, hasWinePrefix: true })), 'proton');
  assert.equal(platform.pickRunner('auto', linux({ kind: 'elf' })), 'native');
  assert.equal(platform.pickRunner(undefined, linux({ kind: 'script' })), 'native');
  assert.equal(platform.pickRunner('wine', linux({ kind: 'elf' })), 'wine');
  assert.equal(platform.pickRunner('proton', linux({ kind: 'pe' })), 'proton');
  assert.equal(platform.pickRunner('auto', { platform: 'win32', kind: 'pe', hasWine: true }), 'native');
});

// ---------------------------------------------------------------- noexec

test('isNoExecMount: the deepest mount decides, escaped spaces included', () => {
  const mounts = [
    '/dev/nvme0n1p2 / btrfs rw,relatime 0 0',
    '/dev/sda4 /mnt/steam ext4 rw,noatime 0 0',
    '/dev/sdb1 /run/media/me/USB\\040Stick vfat rw,nosuid,nodev,noexec 0 0',
    '/dev/sdc1 /mnt/data ntfs3 rw,noexec 0 0',
    '/dev/sdc2 /mnt/data/exec ext4 rw 0 0',
    'proc /proc proc rw,noexec 0 0',
  ].join('\n');
  assert.equal(platform.isNoExecMount('/mnt/steam/Steam/steamapps/common/G/g', mounts), false);
  assert.equal(platform.isNoExecMount('/run/media/me/USB Stick/game.AppImage', mounts), true);
  assert.equal(platform.isNoExecMount('/mnt/data/Games/g.x86_64', mounts), true);
  assert.equal(platform.isNoExecMount('/mnt/data/exec/g', mounts), false);
  assert.equal(platform.isNoExecMount('/mnt/database/g', mounts), false);
  assert.equal(platform.isNoExecMount('/home/me/g', ''), false);
});

// ---------------------------------------------------------------- launch targets

test('launch targets: Lutris and Heroic games go to their launcher through xdg-open', () => {
  const lutris = plan.launchFieldsFromCandidate({ name: 'Road 96', source: 'Lutris', launchTarget: 'lutris:rungameid/1', runner: 'wine', args: '-skip "two words"', winePrefix: '/home/me/Games/road' });
  assert.deepEqual(lutris, { launchTarget: 'lutris:rungameid/1', runner: 'wine', winePrefix: '/home/me/Games/road', launchArgs: ['-skip', 'two words'] });
  assert.equal(platform.isLaunchUri(lutris.launchTarget), true);
  assert.deepEqual(plan.uriCommand(lutris.launchTarget), { cmd: 'xdg-open', argv: ['lutris:rungameid/1'] });
  assert.equal(plan.uriScheme(lutris.launchTarget), 'lutris');
  assert.equal(plan.uriScheme('heroic://launch/gog/1'), 'heroic');

  const heroic = L.parseHeroicGog({ installed: [{ appName: '1207658924', install_path: '/g/witcher', platform: 'windows' }] }, {})[0];
  const fields = plan.launchFieldsFromCandidate(heroic);
  assert.equal(fields.launchTarget, 'heroic://launch/gog/1207658924');
  assert.equal(platform.isLaunchUri(fields.launchTarget), true);
  assert.deepEqual(plan.uriCommand(fields.launchTarget), { cmd: 'xdg-open', argv: ['heroic://launch/gog/1207658924'] });
  const epic = L.parseLegendaryInstalled({ Quail: { title: 'Q', install_path: '/g/q', executable: 'q.exe' } }, { heroic: true, source: 'Heroic', idPrefix: 'heroic:legendary' })[0];
  assert.equal(plan.launchFieldsFromCandidate(epic).launchTarget, 'heroic://launch/legendary/Quail');
});

test('launch targets: Lutris runners map to ours, unknown ones are dropped', () => {
  assert.equal(plan.launchFieldsFromCandidate({ runner: 'linux' }).runner, 'native');
  assert.equal(plan.launchFieldsFromCandidate({ runner: 'dosbox' }).runner, undefined);
  assert.equal(plan.launchFieldsFromCandidate({ runner: 'proton' }).runner, 'proton');
});

test('launch targets: .desktop entries, Wine prefixes and AppImages keep how they ran', () => {
  const desk = plan.launchFieldsFromCandidate({ source: 'desktop', sourceId: 'desktop:/usr/share/applications/supertux2.desktop', launcher: 'desktop', args: ['--fullscreen'] });
  assert.deepEqual(desk, { launchTarget: '/usr/share/applications/supertux2.desktop', launchArgs: ['--fullscreen'] });
  assert.equal(plan.isDesktopFile(desk.launchTarget), true);
  assert.deepEqual(plan.desktopCommand(desk.launchTarget, (c) => c === 'gio'), { cmd: 'gio', argv: ['launch', '/usr/share/applications/supertux2.desktop'] });
  assert.deepEqual(plan.desktopCommand(desk.launchTarget, (c) => c === 'gtk-launch'), { cmd: 'gtk-launch', argv: ['supertux2'] });
  assert.equal(plan.desktopCommand(desk.launchTarget, () => false), null);

  assert.deepEqual(plan.launchFieldsFromCandidate({ source: 'Wine', launcher: '/home/me/.wine', exePath: '/home/me/.wine/drive_c/G/g.exe' }), { winePrefix: '/home/me/.wine', runner: 'wine' });
  assert.deepEqual(plan.launchFieldsFromCandidate({ source: 'AppImage', launcher: 'appimage', args: [] }), {});
  assert.deepEqual(plan.launchFieldsFromCandidate(null), {});
});

test('splitArgs honours quotes and escapes', () => {
  assert.deepEqual(plan.splitArgs(`-a "b c" 'd e' f\\ g ""`), ['-a', 'b c', 'd e', 'f g', '']);
  assert.deepEqual(plan.splitArgs('   '), []);
});
