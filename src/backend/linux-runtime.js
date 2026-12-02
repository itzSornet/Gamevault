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

module.exports = { passwordStoreSwitch, selfCommand, LAUNCH_ARGS };
