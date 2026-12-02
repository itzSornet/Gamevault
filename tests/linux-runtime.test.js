'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { passwordStoreSwitch, selfCommand, LAUNCH_ARGS } = require('../src/backend/linux-runtime.js');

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

test('launch args ask for native Wayland when available', () => {
  assert.deepEqual(LAUNCH_ARGS, ['--ozone-platform-hint=auto']);
});
