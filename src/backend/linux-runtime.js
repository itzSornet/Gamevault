// Linux start-up choices that have to be made before Electron is ready:
// which keyring encrypts sign-in tokens, and how GameVault starts itself again
// (autostart entry). Pure functions; main.js passes in env and argv.

// Chromium picks the keyring from XDG_CURRENT_DESKTOP. It knows GNOME-like
// desktops (libsecret) and KDE (kwallet); on anything else (Hyprland, Sway,
// niri, ...) it falls back to "basic_text", where Electron's safeStorage
// reports no encryption and tokens are kept unencrypted. Those desktops
// almost always run a Secret Service (gnome-keyring, KeePassXC, kwallet's
// bridge), so ask for libsecret there. With no Secret Service running,
// Chromium falls back to basic_text again and the app keeps working.
const KNOWN_DESKTOPS = /(^|:)(gnome|unity|pantheon|xfce|cinnamon|deepin|ukui|budgie|x-cinnamon|kde)(:|$)/i;

function passwordStoreSwitch(env = process.env, argv = process.argv) {
  if ((argv || []).some((a) => String(a).startsWith('--password-store'))) return null; // the user chose
  const desktop = String(env.XDG_CURRENT_DESKTOP || env.DESKTOP_SESSION || '');
  if (KNOWN_DESKTOPS.test(desktop)) return null;
  return 'gnome-libsecret';
}

// The program a desktop entry should run to start this copy of GameVault.
// Inside an AppImage the executable lives in a temporary mount that is gone
// after exit, so the AppImage file itself is used.
function selfCommand(env = process.env, exePath = '') {
  return env.APPIMAGE || exePath;
}

// Electron 29 only goes native Wayland when this is on the command line it was
// started with (setting it from main.js is too late). Desktop entries carry it;
// on X11 it does nothing.
const LAUNCH_ARGS = ['--ozone-platform-hint=auto'];

// Linux-only startup flags. Compositor keybinds on Wayland run
// `gamevault --screenshot` / `--record`; when GameVault was not already
// running these arrived on the first launch and were ignored, opening the
// window instead. They must also start hidden: a compositor hotkey should
// never flash the library over the game. autostart's --hidden gets the same
// no-flash path. Windows keeps its existing startup behaviour.
function linuxLaunchMode(platformName, flags = {}) {
  if (platformName !== 'linux') return { hidden: false, capture: '' };
  const capture = flags.screenshot ? 'screenshot' : flags.record ? 'record' : '';
  return { hidden: !!(flags.hidden || capture), capture };
}

// Linux close button / compositor close (Alt+F4, Super+Q): "Hide to tray"
// means hide, "Quit" means quit, and hide is only safe when a tray icon
// really exists. Hiding without one leaves GameVault running with no way
// back, which is easy to hit on tiling Wayland desktops.
function linuxCloseAction({ closeToTray = true, tray = false } = {}) {
  return closeToTray !== false && !!tray ? 'hide' : 'quit';
}

// On Linux an Electron Tray icon is only shown when the session has a
// StatusNotifier host (KDE, XFCE, Hyprland/Sway bars with a tray module, or
// GNOME with the AppIndicator extension). Without one the Tray object still
// constructs but nothing appears on screen. Ask D-Bus; if gdbus is missing or
// the call fails, assume the tray works so we never change behaviour blindly.
function trayHostAvailable(execFileSync) {
  try {
    const out = String(execFileSync('gdbus', [
      'call', '--session', '--dest', 'org.freedesktop.DBus',
      '--object-path', '/org/freedesktop/DBus',
      '--method', 'org.freedesktop.DBus.NameHasOwner',
      'org.kde.StatusNotifierWatcher',
    ], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }) || '');
    if (/\(\s*false\s*,?\s*\)/.test(out)) return false;
    // A watcher can outlive its panel. Older watchers may lack the property.
    const host = String(execFileSync('gdbus', [
      'call', '--session', '--dest', 'org.kde.StatusNotifierWatcher',
      '--object-path', '/StatusNotifierWatcher',
      '--method', 'org.freedesktop.DBus.Properties.Get',
      'org.kde.StatusNotifierWatcher', 'IsStatusNotifierHostRegistered',
    ], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }));
    return !/<\s*false\s*>/.test(host);
  } catch (_) {
    return true;
  }
}

module.exports = {
  passwordStoreSwitch, selfCommand, LAUNCH_ARGS,
  linuxLaunchMode, linuxCloseAction, trayHostAvailable,
};
