/**
 * Syncs checked-in Android overrides and branded resources from
 * mobile-app/android-res/ into gitignored mobile-app/android/ and stamps
 * versionCode/versionName from mobile-app/package.json.
 *
 * Usage:
 *   node mobile-app/scripts/sync-android-resources.mjs
 *   node mobile-app/scripts/sync-android-resources.mjs --check
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const resSrc = join(mobileRoot, 'android-res');
const androidDir = join(mobileRoot, 'android');
const checkMode = process.argv.includes('--check');

function walkFiles(dir, prefix = '') {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = prefix ? join(prefix, name) : name;
    if (statSync(full).isDirectory()) out.push(...walkFiles(full, rel));
    else out.push(rel);
  }
  return out;
}

const pairs = [
  ['AndroidManifest.xml', 'app/src/main/AndroidManifest.xml'],
  ['MainActivity.java', 'app/src/main/java/ph/shopledger/mobile/MainActivity.java'],
  ['settings.gradle', 'settings.gradle'],
  ['proguard-rules.pro', 'app/proguard-rules.pro'],
  ['app-build.gradle', 'app/build.gradle'],
  ...walkFiles(join(resSrc, 'res')).map(rel => [join('res', rel), join('app/src/main/res', rel)]),
];

if (pairs.length < 10) {
  console.error('sync-android-resources: mobile-app/android-res looks incomplete');
  process.exit(1);
}

for (const [srcRel] of pairs) {
  const full = join(resSrc, srcRel);
  if (!existsSync(full) || statSync(full).size === 0) {
    console.error('sync-android-resources: missing or empty template ' + srcRel);
    process.exit(1);
  }
}

function normGradle(buf) {
  return buf.toString('utf8')
    .replace(/versionCode\s+\d+/, 'versionCode 0')
    .replace(/versionName\s+"[^"]*"/, 'versionName "0"');
}

if (checkMode) {
  if (!existsSync(androidDir)) {
    console.log('android-res check: OK (' + pairs.length + ' template files; no mobile-app/android checkout)');
    process.exit(0);
  }
  let stale = 0;
  for (const [srcRel, dstRel] of pairs) {
    const src = join(resSrc, srcRel);
    const dst = join(androidDir, dstRel);
    if (!existsSync(dst)) { console.error('STALE (missing): ' + dstRel); stale++; continue; }
    const same = srcRel === 'app-build.gradle'
      ? normGradle(readFileSync(src)) === normGradle(readFileSync(dst))
      : Buffer.compare(readFileSync(src), readFileSync(dst)) === 0;
    if (!same) { console.error('STALE: ' + dstRel); stale++; }
  }
  if (stale > 0) {
    console.error('android-res check: ' + stale + ' file(s) out of sync. Run: npm --prefix mobile-app run sync:android');
    process.exit(1);
  }
  console.log('android-res check: OK (' + pairs.length + ' files match mobile-app/android)');
  process.exit(0);
}

if (!existsSync(androidDir)) {
  console.error('sync-android-resources: mobile-app/android missing. Run `npx cap add android` in mobile-app first.');
  process.exit(1);
}

for (const [srcRel, dstRel] of pairs) {
  const src = join(resSrc, srcRel);
  const dst = join(androidDir, dstRel);
  mkdirSync(dirname(dst), { recursive: true });
  writeFileSync(dst, readFileSync(src));
}

// Drop Capacitor's unused default green vector icons if freshly added.
for (const obsolete of [
  'app/src/main/res/drawable/ic_launcher_background.xml',
  'app/src/main/res/drawable-v24/ic_launcher_foreground.xml',
]) {
  const full = join(androidDir, obsolete);
  if (existsSync(full)) rmSync(full);
}

execFileSync(process.execPath, [join(mobileRoot, 'scripts', 'stamp-android-version.mjs')], { stdio: 'inherit' });
console.log('android-res sync: copied ' + pairs.length + ' files -> mobile-app/android');
