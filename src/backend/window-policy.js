// How the main window sizes itself, per platform. Pure: main.js passes in
// process.platform and process.env.
//
// Windows (and macOS) keep exactly the 2.0 behaviour. Linux differs because
// tiling compositors (Hyprland, Sway, niri, i3, ...) decide the window's size
// themselves: a 900 px minimum on a 1280 px screen split in two makes the app
// draw wider than its tile and get cut off, and minimize/maximize buttons
// either do nothing or fight the layout there.

const DEFAULT_LIMITS = Object.freeze({ minWidth: 900, minHeight: 580 });
const LINUX_LIMITS = Object.freeze({ minWidth: 560, minHeight: 400 });
const TILING_LIMITS = Object.freeze({ minWidth: 360, minHeight: 300 });

const TILING_DESKTOPS = /(^|:)(hyprland|sway|niri|river|i3|bspwm|dwm|qtile|awesome|herbstluftwm|xmonad|leftwm|spectrwm|dwl|cosmic-tiling)(:|$)/i;

function isTilingWM(platform = process.platform, env = process.env) {
  if (platform !== 'linux') return false;
  if (env.HYPRLAND_INSTANCE_SIGNATURE || env.SWAYSOCK || env.NIRI_SOCKET || env.I3SOCK) return true;
  return TILING_DESKTOPS.test(String(env.XDG_CURRENT_DESKTOP || env.DESKTOP_SESSION || ''));
}

function windowLimits(platform = process.platform, env = process.env) {
  if (platform !== 'linux') return { ...DEFAULT_LIMITS };
  return { ...(isTilingWM(platform, env) ? TILING_LIMITS : LINUX_LIMITS) };
}

// What the renderer's caption buttons should offer. Tiling compositors size
// and place windows themselves and most have no minimize, so only Close stays.
function captionButtons(platform = process.platform, env = process.env) {
  const tiling = isTilingWM(platform, env);
  return { minimize: !tiling, maximize: !tiling, close: true };
}

module.exports = { isTilingWM, windowLimits, captionButtons, DEFAULT_LIMITS };
