// Each OS's build leaves out the other OS's modules (package.json
// build.win.files / build.linux.files). These tests load the whole app the way
// each build would: as that OS, with the left-out files missing. A require of
// one of them at load time (anywhere main.js pulls in) fails here instead of
// in a user's hands.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const pkg = require('../package.json');

const excluded = (osKey) => (pkg.build[osKey].files || [])
  .filter((f) => f.startsWith('!'))
  .map((f) => path.join(ROOT, f.slice(1)));

// Runs in a child process: fake platform, a stand-in 'electron', blocked files.
const PROBE = `
const Module = require('module');
const path = require('path');
const [platform, blockedJson, root, userData] = process.argv.slice(1);
const blocked = new Set(JSON.parse(blockedJson));
Object.defineProperty(process, 'platform', { value: platform });

// 'electron': every property is a callable stand-in, except what main.js reads as values
const specials = {
  getPath: () => userData, getAppPath: () => root, getVersion: () => '0.0.0-test', getName: () => 'GameVault',
  isPackaged: false, whenReady: () => new Promise(() => {}), requestSingleInstanceLock: () => true,
  getLocale: () => 'en-US', getSystemLocale: () => 'en-US',
};
function stub() {
  return new Proxy(function () {}, {
    get(_, key) {
      if (key === 'then') return undefined;
      if (key === Symbol.toPrimitive) return () => '';
      if (Object.prototype.hasOwnProperty.call(specials, key)) return specials[key];
      return stub();
    },
    apply: () => stub(),
    construct: () => stub(),
  });
}
const electron = stub();
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electron;
  let file = '';
  try { file = Module._resolveFilename(request, parent, isMain); } catch (_) {}
  if (blocked.has(file)) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    throw new Error('left out of the ' + platform + ' build but loaded: ' + relative);
  }
  return load.apply(this, arguments);
};
require(path.join(root, 'main.js'));
// the import sources list runs at the first Import too
require(path.join(root, 'src/backend/importers.js'));
console.log('LOADED');
setTimeout(() => process.exit(0), 300);
`;

function probe(platform, blocked) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-ossplit-'));
  try {
    return spawnSync(process.execPath, ['-e', PROBE, platform, JSON.stringify(blocked), ROOT, userData], { encoding: 'utf8', timeout: 20000 });
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

test('each OS lists the app files itself (a list of only "!…" would pack the whole folder)', () => {
  assert.equal(pkg.build.files, undefined, 'a shared build.files list stops the per-OS exclusions from working');
  for (const osKey of ['win', 'linux']) {
    const files = pkg.build[osKey].files || [];
    for (const f of ['main.js', 'preload.js', 'package.json', 'src/**/*']) assert.ok(files.includes(f), `${osKey} is missing ${f}`);
  }
});

test('every left-out file exists (a renamed module must not slip back in)', () => {
  for (const f of [...excluded('win'), ...excluded('linux')]) assert.ok(fs.existsSync(f), f);
});

test('the Windows build loads without the Linux-only modules', () => {
  const r = probe('win32', excluded('win'));
  assert.match(r.stdout, /LOADED/, r.stderr);
  assert.doesNotMatch(r.stderr, /left out of the/);
});

test('the Linux build loads without the Windows-only modules', () => {
  const r = probe('linux', excluded('linux'));
  assert.match(r.stdout, /LOADED/, r.stderr);
  assert.doesNotMatch(r.stderr, /left out of the/);
});

test('the probe does catch a left-out module loaded at start', () => {
  // main.js loads tracker.js at start: blocking it must fail the probe
  const r = probe('win32', [path.join(ROOT, 'src/backend/tracker.js')]);
  assert.doesNotMatch(r.stdout, /LOADED/);
  assert.match(r.stderr, /left out of the win32 build but loaded: src\/backend\/tracker\.js/);
});
