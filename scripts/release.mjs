/**
 * Builds a signed release APK and, with `--publish`, attaches it to a GitHub release that
 * Obtainium on the phone picks up as an update.
 *
 * The version is package.json's (android/app/build.gradle reads it from there), and the tag
 * is `v` plus that version, so the tag Obtainium reads and the versionName Android reports
 * are the same string. Bump it first with `npm version patch --no-git-tag-version` (or
 * minor), commit, push, then run this.
 *
 * It refuses rather than guesses: an unsigned build, a dirty tree, a commit GitHub does not
 * have, or a version already released all stop it before anything is published.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const publish = process.argv.includes('--publish');
const windows = process.platform === 'win32';

/**
 * npm, npx and gradlew.bat are batch files on Windows and only run through a shell. A shell
 * splits arguments on spaces, so git and gh, which take the release title, never use one.
 */
function needsShell(command) {
  return windows && (command === 'npm' || command === 'npx' || command.endsWith('.bat'));
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { stdio: 'inherit', shell: needsShell(command), ...options });
}

function read(command, args) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: needsShell(command),
  }).trim();
}

function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const tag = `v${version}`;

if (!existsSync(join('android', 'keystore.properties'))) {
  fail(
    'android/keystore.properties is missing, so the build would be unsigned. See "Releases" in the README.',
  );
}
if (read('git', ['status', '--porcelain']) !== '') {
  fail('the working tree has uncommitted changes. Commit them first.');
}
if (read('git', ['tag', '--list', tag]) !== '') {
  fail(`${tag} already exists. Bump the version with npm version patch --no-git-tag-version.`);
}

const commit = read('git', ['rev-parse', 'HEAD']);
if (publish) {
  read('git', ['fetch', '--quiet', 'origin']);
  if (read('git', ['branch', '--remotes', '--contains', commit]) === '') {
    fail(`GitHub does not have ${commit.slice(0, 7)} yet. Push it first.`);
  }
  let released = true;
  try {
    read('gh', ['release', 'view', tag]);
  } catch {
    released = false;
  }
  if (released) fail(`GitHub already has a release ${tag}.`);
}

run('npm', ['run', 'build']);
run('npx', ['cap', 'sync', 'android']);
run(windows ? '.\\gradlew.bat' : './gradlew', ['assembleRelease'], { cwd: 'android' });

const built = join('android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (!existsSync(built)) {
  fail('Gradle produced no signed app-release.apk. Check android/keystore.properties.');
}
mkdirSync('release', { recursive: true });
const apk = join('release', `majula-${version}.apk`);
copyFileSync(built, apk);
console.log(`release: built ${apk} from ${commit.slice(0, 7)}`);

if (!publish) {
  console.log('release: not published. Run npm run release:publish to put it on GitHub.');
  process.exit(0);
}

run('gh', [
  'release',
  'create',
  tag,
  apk,
  '--target',
  commit,
  '--title',
  `Majula ${version}`,
  '--generate-notes',
]);
console.log(`release: published ${tag}`);
