'use strict';
// GameVault — updating a pacman install (/opt/gamevault) from inside the app.
//
// A pacman install can't replace its own files, so the update is the release's
// .pkg.tar.zst, downloaded and checked against the sha256 GitHub publishes for
// it, then installed with `pkexec pacman -U` (the desktop's password dialog).
// Without a polkit agent (common on Hyprland, Sway, …) pkexec can't ask, so a
// terminal opens and runs `sudo pacman -U` instead.
//
// The pure parts (picking the asset, the terminal, the shell line) take their
// inputs as arguments so tests run on any OS.

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');

// Is this process a pacman install? /opt/gamevault, owned by the package.
function isPacmanInstall({ platform, isPackaged, appImage, exePath, exists }) {
  if (platform !== 'linux' || !isPackaged || appImage) return false;
  if (!String(exePath || '').startsWith('/opt/gamevault/')) return false;
  return !!exists('/usr/bin/pacman');
}

function packageName(version) {
  return `gamevault-${String(version).replace(/^v/, '')}-1-x86_64.pkg.tar.zst`;
}

// The release's package asset: { name, url, size, sha256 } or null.
// GitHub lists a "digest" ("sha256:<hex>") for every uploaded asset.
function pkgAssetFor(release, version) {
  const want = packageName(version);
  const a = ((release && release.assets) || []).find((x) => x && x.name === want);
  if (!a || !a.browser_download_url) return null;
  const m = /^sha256:([0-9a-f]{64})$/i.exec(String(a.digest || ''));
  return { name: a.name, url: a.browser_download_url, size: Number(a.size) || 0, sha256: m ? m[1].toLowerCase() : '' };
}

// One line for sh: quote anything.
function shq(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

// What runs in the terminal fallback: install, then start the new version.
function terminalScript(file) {
  return [
    'echo "Updating GameVault. Enter your password to install the update."',
    'echo',
    `if sudo pacman -U --noconfirm ${shq(file)}; then`,
    '  (setsid gamevault >/dev/null 2>&1 &)',
    '  echo; echo "Done. GameVault is starting again."; sleep 2',
    'else',
    '  echo; echo "The update was not installed. Press Enter to close."; read _',
    'fi',
  ].join('\n');
}

// argv for a terminal that runs `script` with sh, or null.
// $TERMINAL first, then xdg-terminal-exec, then the common terminals.
function terminalCommand(script, env, has) {
  const e = env || {};
  const sh = ['sh', '-c', script];
  const known = {
    kitty: (t) => [t, ...sh],
    foot: (t) => [t, ...sh],
    alacritty: (t) => [t, '-e', ...sh],
    wezterm: (t) => [t, 'start', '--', ...sh],
    ghostty: (t) => [t, '-e', ...sh],
    konsole: (t) => [t, '-e', ...sh],
    'gnome-terminal': (t) => [t, '--', ...sh],
    kgx: (t) => [t, '--', ...sh],
    ptyxis: (t) => [t, '--', ...sh],
    'xfce4-terminal': (t) => [t, '-x', ...sh],
    tilix: (t) => [t, '-e', ...sh],
    terminator: (t) => [t, '-x', ...sh],
    xterm: (t) => [t, '-e', ...sh],
  };
  const fromEnv = String(e.TERMINAL || '').trim().split(/\s+/)[0];
  if (fromEnv && has(fromEnv)) {
    const make = known[path.basename(fromEnv)];
    return make ? make(fromEnv) : [fromEnv, '-e', ...sh];
  }
  if (has('xdg-terminal-exec')) return ['xdg-terminal-exec', ...sh];
  for (const name of Object.keys(known)) if (has(name)) return known[name](name);
  return null;
}

// Download `url` to `file`, following GitHub's redirects. onProgress(done, total)
function download(url, file, onProgress, redirects = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'GameVault-App' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        resolve(download(new URL(res.headers.location, url).toString(), file, onProgress, redirects - 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`Download failed (HTTP ${res.statusCode})`)); return; }
      const total = Number(res.headers['content-length']) || 0;
      let done = 0;
      const out = fs.createWriteStream(file);
      res.on('data', (c) => { done += c.length; if (onProgress) onProgress(done, total); });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(file)));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('The download timed out')));
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

// Download and check the package. Returns the file path.
async function fetchPackage(asset, dir, onProgress) {
  if (!asset.sha256) throw new Error('GitHub did not publish a checksum for this update, so it was not installed.');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, asset.name);
  if (fs.existsSync(file) && (await sha256File(file)) === asset.sha256) return file; // already here
  const part = file + '.part';
  try { fs.rmSync(part, { force: true }); } catch (_) {}
  await download(asset.url, part, onProgress);
  const sum = await sha256File(part);
  if (sum !== asset.sha256) {
    try { fs.rmSync(part, { force: true }); } catch (_) {}
    throw new Error('The downloaded update did not match its checksum, so it was not installed.');
  }
  fs.renameSync(part, file);
  return file;
}

// Install with pkexec. Resolves { ok } | { cancelled } | { noAgent } | { error }.
function installWithPkexec(file) {
  return new Promise((resolve) => {
    let err = '';
    let child;
    try {
      child = spawn('pkexec', ['/usr/bin/pacman', '-U', '--noconfirm', file], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) { resolve({ noAgent: true, error: e.message }); return; }
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => resolve({ noAgent: true, error: e.message }));
    child.on('close', (code) => {
      if (code === 0) resolve({ ok: true });
      else if (/authentication agent|no session for cookie|cannot open display/i.test(err) || code === 127 && !err.trim()) resolve({ noAgent: true, error: err.trim() });
      else if (code === 126) resolve({ cancelled: true });
      else resolve({ error: err.trim().split('\n').pop() || `pacman exited with ${code}` });
    });
  });
}

// Open a terminal that runs the install. true if a terminal started.
function installInTerminal(file, env, has) {
  const argv = terminalCommand(terminalScript(file), env, has);
  if (!argv) return false;
  try {
    const child = spawn(argv[0], argv.slice(1), { detached: true, stdio: 'ignore', env });
    child.unref();
    return true;
  } catch (_) { return false; }
}

module.exports = {
  isPacmanInstall,
  packageName,
  pkgAssetFor,
  terminalScript,
  terminalCommand,
  fetchPackage,
  installWithPkexec,
  installInTerminal,
  shq,
};
