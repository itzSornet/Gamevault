// Save finding, backup and restore on Linux: native games, Proton prefixes,
// Steam libraries on other drives, Flatpak Steam, and a Windows backup put
// back under Proton. Fixture folders only, so it runs on Windows too.
// node --test tests/save-linux.test.js
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const { parseLibraryFolders, steamLibraries, linuxSteamRoots, protonPrefixes, prefixUser, loginUserIds, accountId } = require('../src/backend/save-steam.js');
const { candidatesFor, findSaveFolders, expand, protonTokens, linuxTokens, parseSavePaths } = require('../src/backend/save-locations.js');
const { steamAccounts, describeSaveDir, resolveRestoreTarget, prefixHomeOf } = require('../src/backend/save-roots.js');
const { createLocalSaves } = require('../src/backend/local-saves.js');
const { pack } = require('../src/backend/cloud.js');

const ME = '76561199761766476'; // account 1801500748, signed in on this PC
const WIN = '76561199642931604'; // the ID the Windows saves were made under
const PBZ = '4115450';
const old = (ms) => new Date(Date.now() - ms);
const slashes = (p) => String(p).replace(/[\\/]+/g, '/');

function write(file, text = 'x', ageMs = 0) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (ageMs) fs.utimesSync(file, old(ageMs), old(ageMs));
}
const read = (file) => fs.readFileSync(file, 'utf8');

/** A Linux PC: home with Steam in ~/.local/share/Steam, a second library on another drive, Flatpak Steam too. */
function makePC() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-linux-'));
  const home = path.join(root, 'home', 'isaac');
  const steam = path.join(home, '.local', 'share', 'Steam');
  const flat = path.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam');
  const mnt = path.join(root, 'mnt', 'steam', 'SteamLibrary');
  const gone = path.join(root, 'mnt', 'unplugged', 'SteamLibrary');
  fs.mkdirSync(path.join(steam, 'steamapps'), { recursive: true });
  fs.mkdirSync(path.join(steam, 'userdata', '1801500748'), { recursive: true });
  fs.mkdirSync(path.join(mnt, 'steamapps', 'common'), { recursive: true });
  fs.mkdirSync(path.join(flat, 'steamapps'), { recursive: true });
  const esc = (p) => p.replace(/\\/g, '\\\\');
  write(path.join(steam, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders"
{
\t"0"
\t{
\t\t"path"\t\t"${esc(steam)}"
\t\t"apps"
\t\t{
\t\t\t"228980"\t\t"157818239"
\t\t}
\t}
\t"1"
\t{
\t\t"path"\t\t"${esc(mnt)}"
\t\t"apps"
\t\t{
\t\t\t"${PBZ}"\t\t"74211895100"
\t\t}
\t}
\t"2"
\t{
\t\t"path"\t\t"${esc(gone)}"
\t}
}
`);
  write(path.join(flat, 'config', 'loginusers.vdf'), `"users"
{
\t"76561198000000042"
\t{
\t\t"AccountName"\t\t"family"
\t\t"MostRecent"\t\t"0"
\t}
}
`);
  return { root, home, steam, flat, mnt, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** A Proton prefix the way Steam makes it, in <lib>/steamapps/compatdata/<appid>/pfx. */
function makePrefix(lib, appid) {
  const pfx = path.join(lib, 'steamapps', 'compatdata', String(appid), 'pfx');
  for (const d of ['Documents', 'My Documents', 'AppData/Roaming', 'AppData/Local', 'AppData/LocalLow', 'Saved Games']) {
    fs.mkdirSync(path.join(pfx, 'drive_c', 'users', 'steamuser', ...d.split('/')), { recursive: true });
  }
  fs.mkdirSync(path.join(pfx, 'drive_c', 'users', 'Public'), { recursive: true });
  return pfx;
}

const WIKI = `
===Save game data location===
{{Game data|
{{Game data/saves|Windows|{{p|appdata}}\\Foo Studio\\Foo\\Saves\\}}
{{Game data/saves|Windows|{{p|userprofile\\Documents}}\\My Games\\Foo\\{{p|steamid}}\\}}
{{Game data/saves|Windows|{{p|localappdata}}\\FooGame\\Saved\\SaveGames\\}}
{{Game data/saves|Windows|{{p|game}}\\projectfoo\\Saved\\SaveGames\\Steam\\{{P|uid}}\\}}
{{Game data/saves|Windows|{{p|hkcu}}\\Software\\Foo}}
{{Game data/saves|Linux|{{p|xdgdatahome}}/Foo Studio/Foo/saves/}}
{{Game data/saves|Linux|{{p|linuxhome}}/.foo/}}
{{Game data/saves|Linux|{{p|xdgconfighome}}/foo/profiles/}}
{{Game data/saves|Steam|{{p|steam}}\\userdata\\{{p|uid}}\\${PBZ}\\remote\\}}
}}
`;

test('libraryfolders.vdf: new and old layouts, no app sizes taken for paths', () => {
  const now = parseLibraryFolders(`"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"/mnt/steam/Steam"\n\t\t"apps"\n\t\t{\n\t\t\t"228980"\t\t"157818239"\n\t\t}\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"/mnt/steam/SteamLibrary"\n\t}\n}`);
  assert.deepStrictEqual(now, ['/mnt/steam/Steam', '/mnt/steam/SteamLibrary']);
  const older = parseLibraryFolders(`"LibraryFolders"\n{\n\t"TimeNextStatsReport"\t\t"1690000000"\n\t"ContentStatsID"\t\t"-123"\n\t"1"\t\t"D:\\\\SteamLibrary"\n\t"2"\t\t"/media/games/Steam Library"\n}`);
  assert.deepStrictEqual(older, ['D:\\SteamLibrary', '/media/games/Steam Library']);
  assert.deepStrictEqual(parseLibraryFolders(''), []);
});

test('Steam libraries anywhere: the roots, what they list, Flatpak Steam; missing drives left out', () => {
  const pc = makePC();
  try {
    const roots = linuxSteamRoots(pc.home);
    assert.deepStrictEqual(roots.map(slashes), [pc.steam, pc.flat].map(slashes), 'native and Flatpak Steam');
    const libs = steamLibraries(roots);
    assert.deepStrictEqual(libs.map(slashes).sort(), [pc.steam, pc.mnt, pc.flat].map(slashes).sort());
    assert.deepStrictEqual(linuxSteamRoots(null), []);
  } finally { pc.done(); }
});

test('~/.steam/steam linking to the real Steam folder counts once', { skip: process.platform === 'win32' && 'symlinks need admin on Windows' }, () => {
  const pc = makePC();
  try {
    fs.mkdirSync(path.join(pc.home, '.steam'), { recursive: true });
    fs.symlinkSync(pc.steam, path.join(pc.home, '.steam', 'steam'));
    const roots = linuxSteamRoots(pc.home);
    assert.strictEqual(roots.length, 2);
    assert.strictEqual(fs.realpathSync(roots[0]), fs.realpathSync(pc.steam));
    assert.strictEqual(steamLibraries(roots).length, 3);
  } finally { pc.done(); }
});

test('Steam accounts on Linux: userdata and loginusers.vdf, native and Flatpak', () => {
  const pc = makePC();
  try {
    assert.strictEqual(accountId(ME), '1801500748');
    assert.strictEqual(accountId('123'), null);
    assert.deepStrictEqual(loginUserIds(read(path.join(pc.flat, 'config', 'loginusers.vdf'))), ['76561198000000042']);
    assert.deepStrictEqual(steamAccounts([pc.steam, pc.flat]), ['1801500748', '39734314']);
    assert.deepStrictEqual(steamAccounts(pc.steam), ['1801500748'], 'one folder still works');
    assert.deepStrictEqual(steamAccounts([]), []);
  } finally { pc.done(); }
});

test('Proton prefixes in any library, and the profile inside', () => {
  const pc = makePC();
  try {
    const pfx = makePrefix(pc.mnt, PBZ);
    const libs = steamLibraries([pc.steam]);
    assert.deepStrictEqual(protonPrefixes([PBZ, 'gv-123'], libs), [pfx]);
    assert.deepStrictEqual(protonPrefixes(['../etc'], libs), []);
    assert.strictEqual(prefixUser(pfx), path.join(pfx, 'drive_c', 'users', 'steamuser'));
    assert.strictEqual(slashes(prefixHomeOf(path.join(pfx, 'drive_c', 'users', 'steamuser', 'AppData', 'Local', 'X'))), slashes(prefixUser(pfx)));
    assert.strictEqual(prefixHomeOf('/home/a/.local/share/X'), null);
    assert.strictEqual(prefixHomeOf('/x/pfx/drive_c/users/Public/Documents'), null);
  } finally { pc.done(); }
});

test('templates: Windows paths land in the Proton prefix, Linux ones in the home folder', () => {
  const pc = makePC();
  try {
    const pfx = makePrefix(pc.mnt, PBZ);
    const user = path.join(pfx, 'drive_c', 'users', 'steamuser');
    const install = path.join(pc.mnt, 'steamapps', 'common', 'Foo');
    const pt = protonTokens({ pfx, installDir: install, steamDir: pc.steam });
    const at = (raw) => slashes(expand(raw, pt));
    assert.strictEqual(at('{{p|appdata}}\\Foo'), slashes(path.join(user, 'AppData', 'Roaming', 'Foo')));
    assert.strictEqual(at('{{p|localappdata}}\\Foo'), slashes(path.join(user, 'AppData', 'Local', 'Foo')));
    assert.strictEqual(at('{{p|userprofile}}\\Saved Games\\Foo'), slashes(path.join(user, 'Saved Games', 'Foo')));
    assert.strictEqual(at('{{p|userprofile\\Documents}}\\My Games\\Foo'), slashes(path.join(user, 'Documents', 'My Games', 'Foo')));
    assert.strictEqual(at('{{P|userprofile/documents}}\\Foo'), slashes(path.join(user, 'Documents', 'Foo')));
    assert.strictEqual(at('{{p|userprofile\\appdata\\locallow}}\\Co\\Foo'), slashes(path.join(user, 'AppData', 'LocalLow', 'Co', 'Foo')));
    assert.strictEqual(at('{{p|game}}\\Saved'), slashes(path.join(install, 'Saved')), 'the install folder (Z: in the prefix) is the Linux one');
    assert.strictEqual(expand('{{p|hkcu}}\\Software\\Foo', pt), null);
    // no prefix yet: only the install folder and Steam can be filled in
    const none = protonTokens({ pfx: null, installDir: install });
    assert.strictEqual(expand('{{p|appdata}}\\Foo', none), null);
    assert.strictEqual(slashes(expand('{{p|game}}\\Saved', none)), slashes(path.join(install, 'Saved')));

    const lt = linuxTokens({ home: pc.home, installDir: install, env: {} });
    assert.strictEqual(slashes(expand('{{p|xdgdatahome}}/Foo/', lt)), slashes(path.join(pc.home, '.local', 'share', 'Foo')));
    assert.strictEqual(slashes(expand('{{p|xdgconfighome}}/foo', lt)), slashes(path.join(pc.home, '.config', 'foo')));
    assert.strictEqual(slashes(expand('{{p|linuxhome}}/.foo', lt)), slashes(path.join(pc.home, '.foo')));
    const xdg = linuxTokens({ home: pc.home, env: { XDG_DATA_HOME: path.join(pc.root, 'data'), XDG_CONFIG_HOME: path.join(pc.root, 'cfg') } });
    assert.strictEqual(slashes(expand('{{p|xdgdatahome}}/Foo', xdg)), slashes(path.join(pc.root, 'data', 'Foo')));
    assert.strictEqual(slashes(expand('{{p|xdgconfighome}}/Foo', xdg)), slashes(path.join(pc.root, 'cfg', 'Foo')));
    if (process.platform !== 'win32') {
      assert.strictEqual(expand('{{p|xdgdatahome}}\\Foo\\\\Bar\\', { xdgdatahome: '/home/a/.local/share' }), '/home/a/.local/share/Foo/Bar', 'the wiki’s backslashes become slashes');
    }
    assert.deepStrictEqual(parseSavePaths(WIKI, 'Linux').length, 3);
    assert.deepStrictEqual(parseSavePaths(WIKI).length, 5, 'Windows rows stay the default');
  } finally { pc.done(); }
});

test('Find automatically on Linux: native game folders', () => {
  const pc = makePC();
  try {
    const a = path.join(pc.home, '.local', 'share', 'Foo Studio', 'Foo', 'saves');
    const b = path.join(pc.home, '.foo');
    const c = path.join(pc.home, '.config', 'foo', 'profiles');
    const cloud = path.join(pc.steam, 'userdata', '1801500748', PBZ, 'remote');
    write(path.join(a, 'slot1.sav'), 'a', 3_600_000);
    write(path.join(b, 'state.json'), 'b', 7_200_000);
    write(path.join(c, 'p.cfg'), 'c', 1000);
    write(path.join(cloud, 'cloud.sav'), 'd', 86_400_000);
    fs.mkdirSync(path.join(pc.home, '.foo-empty'));
    const found = candidatesFor(WIKI, { name: 'Foo' }, { platform: 'linux', home: pc.home, env: {}, steamDir: pc.steam, libraries: [] });
    assert.deepStrictEqual(found.map((f) => f.path), [c, a, b, cloud], 'newest first');
  } finally { pc.done(); }
});

test('Find automatically on Linux: a Windows game under Proton, prefix and install folder', () => {
  const pc = makePC();
  try {
    const pfx = makePrefix(pc.mnt, PBZ);
    const user = path.join(pfx, 'drive_c', 'users', 'steamuser');
    const install = path.join(pc.mnt, 'steamapps', 'common', 'Foo');
    const roaming = path.join(user, 'AppData', 'Roaming', 'Foo Studio', 'Foo', 'Saves');
    const docs = path.join(user, 'Documents', 'My Games', 'Foo', ME);
    // the wiki says "projectfoo": the disk says "ProjectFoo" (Linux is case-sensitive)
    const inGame = path.join(install, 'ProjectFoo', 'Saved', 'SaveGames', 'Steam', ME);
    write(path.join(roaming, 'a.sav'), 'a', 3000);
    write(path.join(docs, 'b.sav'), 'b', 2000);
    write(path.join(inGame, 'c.sav'), 'c', 1000);
    const game = { name: 'Foo', steamAppId: PBZ, installDir: install };
    const opts = { platform: 'linux', home: pc.home, env: {}, steamDir: pc.steam, steamDirs: [pc.steam] };
    // Windows can open the fixture regardless of the spelling in the wiki.
    const comparable = (paths) => process.platform === 'win32' ? paths.map((file) => file.toLowerCase()) : paths;
    const found = candidatesFor(WIKI, game, opts).map((f) => f.path);
    assert.deepStrictEqual(comparable(found), comparable([inGame, docs, roaming]));
    // a non-Steam game GameVault runs in compatdata/<game id>
    const own = makePrefix(pc.steam, 'gv-123');
    const ownSave = path.join(own, 'drive_c', 'users', 'steamuser', 'AppData', 'Local', 'FooGame', 'Saved', 'SaveGames');
    write(path.join(ownSave, 'x.sav'));
    assert.deepStrictEqual(candidatesFor(WIKI, { name: 'Foo', id: 'gv-123' }, opts).map((f) => f.path), [ownSave]);
    // never run yet (no prefix): the install folder still counts
    fs.rmSync(path.join(pc.mnt, 'steamapps', 'compatdata'), { recursive: true });
    assert.deepStrictEqual(comparable(candidatesFor(WIKI, game, opts).map((f) => f.path)), comparable([inGame]));
  } finally { pc.done(); }
});

test('findSaveFolders asks the wiki and reads the Linux and Proton rows', async () => {
  const pc = makePC();
  try {
    const install = path.join(pc.mnt, 'steamapps', 'common', 'Foo');
    const inGame = path.join(install, 'projectfoo', 'Saved', 'SaveGames', 'Steam', ME);
    write(path.join(inGame, 'c.sav'));
    const fetch = async (url) => ({
      ok: true,
      json: async () => (url.includes('cargoquery') ? { cargoquery: [{ title: { page: 'Foo' } }] } : { parse: { wikitext: WIKI } }),
    });
    const r = await findSaveFolders({ name: 'Foo', steamAppId: PBZ, installDir: install }, { fetch, platform: 'linux', home: pc.home, env: {}, steamDirs: [pc.steam] });
    assert.strictEqual(r.page, 'Foo');
    assert.deepStrictEqual(r.candidates.map((c) => c.path), [inGame]);
  } finally { pc.done(); }
});

/** A backup made on Windows, written where local-saves keeps copies. */
function windowsBackup(copies, gameId, t, { dir, installDir, home, files }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-winsrc-'));
  try {
    const list = Object.entries(files).map(([p, text]) => {
      const full = path.join(tmp, ...p.split('/'));
      write(full, text);
      return { p, size: Buffer.byteLength(text), mtime: t, full };
    }).sort((a, b) => (a.p < b.p ? -1 : 1));
    // describeSaveDir reads the Windows path the same on any OS
    const source = describeSaveDir(dir, { installDir, home });
    fs.mkdirSync(path.join(copies, gameId), { recursive: true });
    fs.writeFileSync(path.join(copies, gameId, `${t}.gvs`), zlib.gzipSync(pack(list, source)));
    return { id: `${gameId}/${t}`, source };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

test('Phantom Blade Zero: a Windows backup from the install folder, restored under Proton', async () => {
  const pc = makePC();
  try {
    const copies = path.join(pc.root, 'copies');
    const winInstall = 'D:\\SteamLibrary\\steamapps\\common\\PBZ';
    const files = { 'PBZSaveGame.sav': 'chapter 7', '1RealTime/20261128-100924-627.sav': 'auto', '3Daily/20261127-090000-000.sav': 'daily' };
    const bk = windowsBackup(copies, 'pbz', 1_795_000_000_000, {
      dir: `${winInstall}\\ProjectPBZ\\Saved\\SaveGames\\Steam\\${WIN}`, installDir: winInstall, home: 'C:\\Users\\isaac', files,
    });
    assert.strictEqual(bk.source.kind, 'steam64');
    assert.strictEqual(bk.source.id, WIN);

    // on Linux the game is in /mnt/steam/SteamLibrary; Steam Cloud already made this account's folder
    const install = path.join(pc.mnt, 'steamapps', 'common', 'PBZ');
    const mine = path.join(install, 'ProjectPBZ', 'Saved', 'SaveGames', 'Steam', ME);
    write(path.join(mine, 'steam_autocloud.vdf'), 'cloud', 3_600_000);
    const pfx = makePrefix(pc.mnt, PBZ);
    const prefixHome = prefixUser(pfx);
    const ls = createLocalSaves({ dir: copies, device: 'Linux PC' });
    const accounts = steamAccounts([pc.steam, pc.flat]);
    const base = { gameId: 'pbz', backupId: bk.id, accounts, home: pc.home, prefixHome };

    // 1) Find automatically lands in this account's folder…
    const wiki = '{{Game data/saves|Windows|{{P|game}}\\ProjectPBZ\\Saved\\SaveGames\\Steam\\{{P|uid}}\\}}';
    const found = candidatesFor(wiki, { name: 'Phantom Blade Zero', steamAppId: PBZ, installDir: install }, { platform: 'linux', home: pc.home, env: {}, steamDirs: [pc.steam] });
    assert.deepStrictEqual(found.map((f) => f.path), [mine]);
    // …and a restore there writes the Windows files into it, keeping what was there aside
    let r = await ls.restoreBackup({ ...base, saveDir: found[0].path, installDir: install });
    assert.strictEqual(r.target, mine);
    assert.strictEqual(read(path.join(mine, 'PBZSaveGame.sav')), 'chapter 7');
    assert.strictEqual(read(path.join(mine, '1RealTime', '20261128-100924-627.sav')), 'auto');
    assert.strictEqual(read(path.join(mine, 'steam_autocloud.vdf')), 'cloud', 'Steam’s own file stays');
    assert.ok(r.safety && fs.existsSync(path.join(r.safety, 'steam_autocloud.vdf')), 'the folder it replaced is kept');
    assert.ok(!fs.existsSync(path.join(mine, '..', WIN)), 'nothing made for the Windows ID');

    // 2) no save folder set: worked out from the backup's install folder
    fs.rmSync(path.join(mine, 'PBZSaveGame.sav'));
    r = await ls.restoreBackup({ ...base, saveDir: null, installDir: install });
    assert.strictEqual(r.target, mine);
    assert.strictEqual(read(path.join(mine, 'PBZSaveGame.sav')), 'chapter 7');

    // 3) picked the "Steam" folder above it: into this account's folder, not the parent
    r = await ls.restoreBackup({ ...base, saveDir: path.dirname(mine), installDir: install });
    assert.strictEqual(r.target, mine);
    assert.ok(!fs.existsSync(path.join(path.dirname(mine), 'PBZSaveGame.sav')));

    // 4) the game isn't installed here: it asks, and writes nothing
    r = await ls.restoreBackup({ ...base, saveDir: null, installDir: null });
    assert.strictEqual(r.pending, 'folder');
    assert.strictEqual(r.source, bk.source.dir);
  } finally { pc.done(); }
});

test('a Windows backup with no install folder recorded still finds steamapps/common/<game>', () => {
  const pc = makePC();
  try {
    const install = path.join(pc.mnt, 'steamapps', 'common', 'PBZ');
    const mine = path.join(install, 'ProjectPBZ', 'Saved', 'SaveGames', 'Steam', ME);
    fs.mkdirSync(mine, { recursive: true });
    const source = describeSaveDir(`E:\\Games\\SteamLibrary\\steamapps\\common\\PBZ\\ProjectPBZ\\Saved\\SaveGames\\Steam\\${WIN}`, { home: 'C:\\Users\\isaac' });
    assert.deepStrictEqual(resolveRestoreTarget({ source, installDir: install, home: pc.home }), { target: mine });
  } finally { pc.done(); }
});

test('Windows AppData backup restored into the Proton prefix, and back up again on Linux', async () => {
  const pc = makePC();
  try {
    const copies = path.join(pc.root, 'copies');
    const bk = windowsBackup(copies, 'foo', 1_795_000_000_000, {
      dir: 'C:\\Users\\isaac\\AppData\\Local\\FooGame\\Saved\\SaveGames', home: 'C:\\Users\\isaac', installDir: 'C:\\Games\\Foo',
      files: { 'slot1.sav': 'boss 4', 'Config/user.ini': 'fov=90' },
    });
    const pfx = makePrefix(pc.mnt, PBZ);
    const prefixHome = prefixUser(pfx);
    const target = path.join(prefixHome, 'AppData', 'Local', 'FooGame', 'Saved', 'SaveGames');
    const ls = createLocalSaves({ dir: copies, device: 'Linux PC' });

    // the game hasn't made its folder in the prefix yet: ask, write nothing (not into ~/AppData)
    let r = await ls.restoreBackup({ gameId: 'foo', backupId: bk.id, saveDir: null, home: pc.home, prefixHome });
    assert.strictEqual(r.pending, 'folder');
    assert.ok(!fs.existsSync(path.join(pc.home, 'AppData')));

    fs.mkdirSync(target, { recursive: true });
    r = await ls.restoreBackup({ gameId: 'foo', backupId: bk.id, saveDir: null, home: pc.home, prefixHome });
    assert.strictEqual(r.target, target);
    assert.strictEqual(read(path.join(target, 'slot1.sav')), 'boss 4');
    assert.strictEqual(read(path.join(target, 'Config', 'user.ini')), 'fov=90');

    // round trip on Linux: back it up, play on, restore the copy
    // (a restore counts as backed up: force a new copy)
    const made = await ls.backupSaves({ gameId: 'foo', gameName: 'Foo', saveDir: target, home: pc.home, force: true });
    assert.ok(made.backup);
    const desc = describeSaveDir(target, { home: pc.home });
    assert.strictEqual(slashes(desc.winHome), slashes(prefixHome), 'a backup from a prefix remembers its profile folder');
    write(path.join(target, 'slot1.sav'), 'boss 5');
    r = await ls.restoreBackup({ gameId: 'foo', backupId: made.backup.id, saveDir: target, home: pc.home, prefixHome });
    assert.strictEqual(r.target, target);
    assert.strictEqual(read(path.join(target, 'slot1.sav')), 'boss 4');

    // that Linux backup on another prefix (the game moved library, or another PC): same place in the new prefix
    const pfx2 = makePrefix(pc.steam, PBZ);
    const target2 = path.join(prefixUser(pfx2), 'AppData', 'Local', 'FooGame', 'Saved', 'SaveGames');
    fs.mkdirSync(target2, { recursive: true });
    r = await ls.restoreBackup({ gameId: 'foo', backupId: made.backup.id, saveDir: null, home: pc.home, prefixHome: prefixUser(pfx2) });
    assert.strictEqual(r.target, target2);
    assert.strictEqual(read(path.join(target2, 'slot1.sav')), 'boss 4');
  } finally { pc.done(); }
});

test('native Linux saves: back up and restore round trip with no folder set', async () => {
  const pc = makePC();
  try {
    const dir = path.join(pc.home, '.local', 'share', 'Foo Studio', 'Foo', 'saves');
    write(path.join(dir, 'slot1.sav'), 'level 3');
    const ls = createLocalSaves({ dir: path.join(pc.root, 'copies') });
    const made = await ls.backupSaves({ gameId: 'n', saveDir: dir, home: pc.home });
    write(path.join(dir, 'slot1.sav'), 'level 1');
    const r = await ls.restoreBackup({ gameId: 'n', backupId: made.backup.id, saveDir: null, home: pc.home });
    assert.strictEqual(r.target, dir);
    assert.strictEqual(read(path.join(dir, 'slot1.sav')), 'level 3');
  } finally { pc.done(); }
});
