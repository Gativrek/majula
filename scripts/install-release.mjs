/**
 * Installs the signed APK that `npm run release:apk` built for the current version on the
 * phone connected over USB, keeping its data. The first install of a release-signed build
 * over a debug-signed one is refused by Android: see "Releases" in the README.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const apk = join('release', `majula-${version}.apk`);
if (!existsSync(apk)) {
  console.error(`install-release: ${apk} is missing. Run npm run release:apk first.`);
  process.exit(1);
}
execFileSync('adb', ['install', '-r', apk], { stdio: 'inherit' });
