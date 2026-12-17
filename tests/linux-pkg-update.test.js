const test = require('node:test');
const assert = require('node:assert');
const u = require('../src/backend/linux-pkg-update.js');

test('only a packaged /opt/gamevault build on Linux with pacman counts as a pacman install', () => {
  const base = { platform: 'linux', isPackaged: true, appImage: '', exePath: '/opt/gamevault/gamevault', exists: (p) => p === '/usr/bin/pacman' };
  assert.equal(u.isPacmanInstall(base), true);
  assert.equal(u.isPacmanInstall({ ...base, platform: 'win32' }), false);
  assert.equal(u.isPacmanInstall({ ...base, appImage: '/home/me/GameVault.AppImage' }), false);
  assert.equal(u.isPacmanInstall({ ...base, isPackaged: false }), false);
  assert.equal(u.isPacmanInstall({ ...base, exePath: '/usr/lib/gamevault/gamevault' }), false);
  assert.equal(u.isPacmanInstall({ ...base, exists: () => false }), false);
});

test('the package asset comes with its GitHub sha256', () => {
  const sum = 'a'.repeat(64);
  const release = { assets: [
    { name: 'GameVault-2.2.0.AppImage', browser_download_url: 'https://x/a', digest: 'sha256:' + 'b'.repeat(64) },
    { name: 'gamevault-2.2.0-1-x86_64.pkg.tar.zst', browser_download_url: 'https://x/p', size: 90, digest: 'sha256:' + sum },
  ] };
  assert.deepEqual(u.pkgAssetFor(release, 'v2.2.0'), { name: 'gamevault-2.2.0-1-x86_64.pkg.tar.zst', url: 'https://x/p', size: 90, sha256: sum });
  assert.equal(u.pkgAssetFor(release, '2.3.0'), null);
  assert.equal(u.pkgAssetFor({ assets: [{ ...release.assets[1], digest: null }] }, '2.2.0').sha256, '');
});

test('the terminal fallback quotes the package path and starts GameVault after', () => {
  const s = u.terminalScript("/tmp/it's here/gamevault-2.2.0-1-x86_64.pkg.tar.zst");
  assert.match(s, /sudo pacman -U --noconfirm '\/tmp\/it'\\''s here\/gamevault-2\.2\.0-1-x86_64\.pkg\.tar\.zst'/);
  assert.match(s, /setsid gamevault/);
});

test('picks $TERMINAL, then xdg-terminal-exec, then a known terminal', () => {
  const has = (list) => (c) => list.includes(c);
  assert.deepEqual(u.terminalCommand('X', { TERMINAL: 'kitty' }, has(['kitty'])), ['kitty', 'sh', '-c', 'X']);
  assert.deepEqual(u.terminalCommand('X', { TERMINAL: 'myterm' }, has(['myterm'])), ['myterm', '-e', 'sh', '-c', 'X']);
  assert.deepEqual(u.terminalCommand('X', {}, has(['xdg-terminal-exec', 'kitty'])), ['xdg-terminal-exec', 'sh', '-c', 'X']);
  assert.deepEqual(u.terminalCommand('X', {}, has(['gnome-terminal'])), ['gnome-terminal', '--', 'sh', '-c', 'X']);
  assert.deepEqual(u.terminalCommand('X', { TERMINAL: 'gone' }, has(['alacritty'])), ['alacritty', '-e', 'sh', '-c', 'X']);
  assert.equal(u.terminalCommand('X', {}, has([])), null);
});
