'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { passwordStoreSwitch, selfCommand, linuxLaunchMode, linuxCloseAction, trayHostAvailable } = require('../src/backend/linux-runtime.js');
const platform = require('../src/backend/platform.js');

test('keyring: desktops Chromium knows keep their own choice', () => {
  for (const d of ['GNOME', 'ubuntu:GNOME', 'KDE', 'XFCE', 'X-Cinnamon', 'Budgie:GNOME', 'Pantheon']) {
    assert.equal(passwordStoreSwitch({ XDG_CURRENT_DESKTOP: d }, []), null, d);
  }
});

test('keyring: other desktops ask for libsecret', () => {
  for (const d of ['Hyprland', 'sway', 'niri', 'river', '']) {
    assert.equal(passwordStoreSwitch({ XDG_CURRENT_DESKTOP: d }, []), 'gnome-libsecret', d || '(unset)');
  }
});

test('keyring: a --password-store flag from the user wins', () => {
  assert.equal(passwordStoreSwitch({ XDG_CURRENT_DESKTOP: 'Hyprland' }, ['gamevault', '--password-store=basic']), null);
});

test('self command: the AppImage file, not its temporary mount', () => {
  assert.equal(selfCommand({ APPIMAGE: '/home/u/Apps/GameVault.AppImage' }, '/tmp/.mount_GameVa/gamevault'), '/home/u/Apps/GameVault.AppImage');
  assert.equal(selfCommand({}, '/opt/gamevault/gamevault'), '/opt/gamevault/gamevault');
});

test('Wayland is reported only when the process really chose the Wayland backend', () => {
  const waylandEnv = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-1' };
  const argv = (...args) => ['gamevault', ...args];
  assert.equal(platform.isWayland(waylandEnv, argv(), 'linux'), true);
  assert.equal(platform.isWayland(waylandEnv, argv('--ozone-platform=x11'), 'linux'), false);
  assert.equal(platform.isWayland({ WAYLAND_DISPLAY: 'wayland-0' }, argv(), 'linux'), false);
  assert.equal(platform.isWayland({}, argv('--ozone-platform=wayland'), 'linux'), true);
  assert.equal(platform.isWayland({ XDG_SESSION_TYPE: 'x11' }, argv(), 'linux'), false);
  assert.equal(platform.isWayland(waylandEnv, argv(), 'win32'), false);
  assert.equal(platform.isWayland(waylandEnv, argv(), 'darwin'), false);
});

test('Linux first launch starts hidden for autostart and compositor capture flags; Windows does not', () => {
  assert.deepEqual(linuxLaunchMode('linux', { screenshot: true }), { hidden: true, capture: 'screenshot' });
  assert.deepEqual(linuxLaunchMode('linux', { record: true }), { hidden: true, capture: 'record' });
  assert.deepEqual(linuxLaunchMode('linux', { hidden: true }), { hidden: true, capture: '' });
  assert.deepEqual(linuxLaunchMode('linux', {}), { hidden: false, capture: '' });
  assert.deepEqual(linuxLaunchMode('win32', { screenshot: true, hidden: true }), { hidden: false, capture: '' });
  assert.deepEqual(linuxLaunchMode('darwin', { record: true }), { hidden: false, capture: '' });
});

test('Linux close hides only with Hide-to-tray chosen and a tray icon present', () => {
  assert.equal(linuxCloseAction({ closeToTray: true, tray: true }), 'hide');
  assert.equal(linuxCloseAction({ closeToTray: false, tray: true }), 'quit');
  assert.equal(linuxCloseAction({ closeToTray: true, tray: false }), 'quit');
  assert.equal(linuxCloseAction({ closeToTray: false, tray: false }), 'quit');
  assert.equal(linuxCloseAction({}), 'quit');
});

test('tray host check: true for a StatusNotifierWatcher, false when D-Bus says no, assume yes if gdbus is missing', () => {
  assert.equal(trayHostAvailable(() => '(true,)\n'), true);
  assert.equal(trayHostAvailable(() => '(false,)\n'), false);
  assert.equal(trayHostAvailable(() => '(false)'), false);
  assert.equal(trayHostAvailable(() => 'garbage'), true);
  assert.equal(trayHostAvailable(() => { throw new Error('ENOENT'); }), true);
});

test('a watcher without a registered tray host cannot display an icon', () => {
  const check = host => trayHostAvailable((command, args) =>
    args.includes('IsStatusNotifierHostRegistered') ? '(<' + host + '>,)' : '(true,)');
  assert.equal(check(false), false);
  assert.equal(check(true), true);
});
