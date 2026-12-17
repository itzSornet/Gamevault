const test = require('node:test');
const assert = require('node:assert');
const { isTilingWM, windowLimits, captionButtons } = require('../src/backend/window-policy.js');

test('Windows keeps the 2.0 window exactly', () => {
  const env = { XDG_CURRENT_DESKTOP: 'Hyprland', HYPRLAND_INSTANCE_SIGNATURE: 'x' }; // ignored off Linux
  assert.deepStrictEqual(windowLimits('win32', env), { minWidth: 900, minHeight: 580 });
  assert.deepStrictEqual(captionButtons('win32', env), { minimize: true, maximize: true, close: true });
  assert.strictEqual(isTilingWM('win32', env), false);
});

test('macOS keeps the 2.0 window too', () => {
  assert.deepStrictEqual(windowLimits('darwin', {}), { minWidth: 900, minHeight: 580 });
});

test('tiling compositors are recognised on Linux', () => {
  for (const env of [
    { HYPRLAND_INSTANCE_SIGNATURE: 'abc' },
    { SWAYSOCK: '/run/user/1000/sway.sock' },
    { NIRI_SOCKET: '/run/user/1000/niri.sock' },
    { XDG_CURRENT_DESKTOP: 'Hyprland' },
    { XDG_CURRENT_DESKTOP: 'sway' },
    { XDG_CURRENT_DESKTOP: 'river' },
  ]) assert.strictEqual(isTilingWM('linux', env), true, JSON.stringify(env));
  for (const env of [{ XDG_CURRENT_DESKTOP: 'KDE' }, { XDG_CURRENT_DESKTOP: 'GNOME' }, {}]) {
    assert.strictEqual(isTilingWM('linux', env), false, JSON.stringify(env));
  }
});

test('Linux windows can shrink; tiling ones the most, with only Close', () => {
  const tiling = { XDG_CURRENT_DESKTOP: 'Hyprland' };
  assert.ok(windowLimits('linux', tiling).minWidth < windowLimits('linux', { XDG_CURRENT_DESKTOP: 'KDE' }).minWidth);
  assert.ok(windowLimits('linux', { XDG_CURRENT_DESKTOP: 'KDE' }).minWidth < 900);
  assert.deepStrictEqual(captionButtons('linux', tiling), { minimize: false, maximize: false, close: true });
  assert.deepStrictEqual(captionButtons('linux', { XDG_CURRENT_DESKTOP: 'KDE' }), { minimize: true, maximize: true, close: true });
});
