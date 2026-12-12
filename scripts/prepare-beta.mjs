// Turns a checkout into a beta build: its own application id and name, its own version, and no
// production update check. Run this before `npx cap add android` so the generated project and the
// synced web bundle already carry the beta identity.
//
//   node scripts/prepare-beta.mjs
//   K1_APP_ID=... K1_APP_NAME=... APP_VERSION=... node scripts/prepare-android.mjs
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const appId = process.env.K1_BETA_APP_ID || 'com.joyanto.k1agent.beta';
const appName = process.env.K1_BETA_APP_NAME || 'K1 Beta';
const version = process.env.APP_VERSION || '2.0.0-beta';

const fail = (msg) => { console.error('prepare-beta: ' + msg); process.exit(1); };
const read = (p) => fs.readFileSync(p, 'utf8');
const replaceOnce = (file, re, to, what) => {
  const s = read(file);
  if (!re.test(s)) fail('could not find ' + what + ' in ' + path.relative(root, file));
  fs.writeFileSync(file, s.replace(re, to));
};

// The version string keeps the numbers first: versionCode is derived from it (2.0.0-beta -> 2000000),
// and parseVer() in update.js reads the same leading numbers.
if (!/^\d+\.\d+\.\d+/.test(version)) fail('APP_VERSION must start with a version number, got ' + version);

const cfg = path.join(root, 'www/js/config.js');
replaceOnce(cfg, /(\bAPP_NAME\s*=\s*')[^']*(')/, `$1${appName}$2`, 'APP_NAME');
replaceOnce(cfg, /(\bAPP_VERSION\s*=\s*')[^']*(')/, `$1${version}$2`, 'APP_VERSION');
replaceOnce(cfg, /(\bUPDATE_CHANNEL\s*=\s*')[^']*(')/, `$1beta$2`, 'UPDATE_CHANNEL');

const capFile = path.join(root, 'capacitor.config.json');
const cap = JSON.parse(read(capFile));
cap.appId = appId;
cap.appName = appName;
fs.writeFileSync(capFile, JSON.stringify(cap, null, 2) + '\n');

const pkgFile = path.join(root, 'package.json');
const pkg = JSON.parse(read(pkgFile));
pkg.version = version;
fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');

console.log(`prepare-beta: ${appName} ${appId} ${version}`);
