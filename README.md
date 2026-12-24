# Majula

A personal all-in-one capture app for one Android phone. Notes, to-dos, reading queue,
network log, habit streaks, a running-low list, a cookbook, workout logs and places to try —
all in one place, all offline, all on the device.

> **This is built for one person and is not supported.**
> It is published here because the code may be useful to read, not because it is a product.
> No issue triage, no feature requests, no support. Fork it if you want it.

---

## What it is

The phone is a capture surface and a glance view: an idea on the bus, a recipe while
cooking, a tap to log a habit. Review, organisation and deep work happen elsewhere —
the computer, a notebook, paper.

**The design test applied to every feature:** can it be done in seconds, one-handed,
with no signal? If not, it is not in this app.

---

## What it does

One tap from the home screen opens quick capture. It defaults to a note; a row of chips
switches the type. Everything else is a view over the same store.

| Module | What it captures |
|---|---|
| **Notes** | Free text, optional tags |
| **To-do** | Text, done flag |
| **Reading queue** | Title, optional URL, optional attached PDF, read status |
| **Network log** | Who you met, where, and a line of context |
| **Habit streak** | One tap logs today; shows the current streak |
| **Running-low list** | Tap to add when you notice; check off when bought |
| **Cookbook** | Ingredients, ordered steps, servings |
| **Workout routine** | Routine templates and session logs, over an exercise catalog |
| **Places to try** | Name, note, optional coordinates |

Across all of them:

- **Global search** over the title and body of every entity.
- **Tag views** — saved filters over the single item store. Most modules are views,
  not separate screens with separate storage.
- **Kitchen mode** — an open recipe keeps the screen awake and uses large type.
- **Swipe between modules** — the next list slides in under the finger and settles
  once it is far enough over.
- **Share to the computer** — an open note has Share, and a tag view has Share all, which
  hand plain text to Android's share sheet: Quick Share to the PC, email, a chat with
  yourself. Tag things `#pc` during the day and send the lot from your desk.
- **Export and backup** — see below. Not optional.

Primary actions sit in the lower half of the screen. Cold start to typing in quick
capture is under about two seconds on the phone it was built for.

---

## What it deliberately does not do

These are not missing features. They are decisions.

- No accounts, no login, no credentials of any kind.
- No full two-way sync, no server, no cloud. Edits happen on the phone; the computer looks
  at a copy, and the only thing it can send back is a ticked to-do.
- No calendar.
- No analytics, charts or statistics screens. The habit streak count is the only number.
- No PDF annotation, highlighting or margin notes.
- No pantry quantities or depletion logic. The running-low list is a list.
- No follow-up or review workflow on the network log. It captures; that is all.
- No question bank or study tools.
- No budgeting, spending charts or finance dashboards. Money is a separate concern, and
  this app is neither upstream nor downstream of one.
- No integration with, or migration from, the owner's other projects.
- No settings for preferences the owner does not personally have.
- No abstractions for hypothetical users.

---

## Your data

- Everything lives in a SQLite database on the phone. Nothing leaves the device unless
  you send it: Share hands text to an app you pick, and the app itself has no network
  code.
- Every feature works with no network. This is not a degraded mode; it is the only mode.
- **Losing the phone loses the data** unless it has been exported. Export is therefore a
  hard requirement, not a nice-to-have.
- **Export** writes all tables to `majula-export.json`, tagged with its schema version,
  alongside a `pdfs/` directory holding every attached PDF. A flag excludes the PDFs for
  a quick data-only dump. You pick the folder in Android's own picker — normally
  `Documents/Majula` — because after a reinstall Android will not let the app overwrite
  an export its previous install wrote.
- **Import** restores from that export by replacing the database, not merging into it.
  You pick the folder the same way, for the same reason. It refuses exports from a newer
  schema version and migrates older ones.
- **Before every import, the data being replaced is saved** in the app's private storage.
  If the import stops partway, or it was the wrong export, **Restore** in Backup puts that
  data back — and saves what it replaces, so Restore again undoes the restore. The newest
  three are kept.
- **Copy for the computer** (off until you pick a folder) keeps `majula-live.json`, a
  data-only export, up to date each time you leave the app. A folder-sync tool of your
  choice can carry it to a desktop viewer. The viewer can tick to-dos by writing
  `majula-from-pc.json` in the same folder; Majula applies each tick once, when it opens.
- Attached PDFs are copied into the app's private storage on import, so links never break
  when the original is moved, renamed or deleted. Because that copy is often the only one
  left, exports include it by default.
- Deletes are soft and keep their attached files. A separate purge action is what actually
  removes a row and its PDF, so an accidental delete is recoverable until you purge.

---

## How it is built

- **Packaging:** Capacitor wrapping a web frontend. Android is the only target; iOS is
  not planned.
- **Frontend:** Preact, authored with JSX aliased from React, bundled with Vite.
  TypeScript in strict mode — `items.type` is a discriminated union with a payload shape
  per variant, which is where a wrong shape would otherwise fail silently.
- **Storage:** SQLite via `@capacitor-community/sqlite`, with full-text search through an
  external-content FTS5 table kept in sync by triggers. There is no `LIKE` fallback: the
  phone was checked for FTS5 before the index was built, so a device without it fails
  loudly at the migration rather than searching differently.
- **PDFs:** copied into private app storage on attach, rendered with PDF.js, last page
  remembered.
- **Schema:** a single generic `items` table with a JSON payload for type-specific fields,
  plus `tags` and an event table for habit check-ins. Soft deletes. Timestamps in ISO 8601
  UTC; habit dates as local `YYYY-MM-DD`. Workout exercises are catalog entities referenced
  by id, so renaming one propagates to every routine and every past log.
- **Migrations:** numbered, forward-only, each bumping the stored schema version.

---

## Look

Gold and yellow on black. The app icon is a Dark Souls II bonfire — gold flame, black
background.

---

## Install

Android only. Build it from source, or install a signed release from GitHub through
[Obtainium](https://github.com/ImranR98/Obtainium) (see Releases below). There is no store
listing.

You need Node 22 or newer — the tests run TypeScript directly — a JDK with `JAVA_HOME`
pointing at it, and the Android SDK. Android Studio supplies the last two.

```
npm install
```

Then write `android/local.properties` with the SDK path. It is not committed, and a Java
properties file reads a backslash as an escape, so use forward slashes:

```
sdk.dir=C:/Users/<you>/AppData/Local/Android/Sdk
```

With the phone connected and USB debugging on:

```
npm run apk
npm run install:apk
```

`npm run apk` calls `.\gradlew.bat`, so it is Windows-only as written. Elsewhere, run
`npm run sync` and then `./gradlew assembleDebug` inside `android/`.

The app cannot run in a desktop browser: SQLite is a native plugin, so `npm run dev`
renders the UI and then says plainly that it has no database. That failure is deliberate,
not a bug to fix — acceptance runs on the device anyway.

The rest of the scripts: `npm run typecheck`, `npm test` (Node's own runner, over
`test/*.test.ts`), `npm run build`, and `npm run sync` to push a build into the Android
project after any dependency change.

---

## Releases

A release is a signed APK attached to a GitHub release, which Obtainium on the phone
installs as an update. Android installs an update only if it is signed with the same key
as the installed app, so every release must use one key, kept off the repository and
backed up. **Lose the key and the next update cannot install**: the only way forward is
an uninstall, which deletes the database.

### Once: the signing key

Make the key somewhere outside the repository. `keytool` comes with the JDK and asks for
the passwords itself:

```
keytool -genkeypair -keystore C:/Users/<you>/keys/majula-release.keystore -alias majula -keyalg RSA -keysize 4096 -validity 36500
```

Back the keystore file up, with its passwords, somewhere other than this computer. Then
write `android/keystore.properties`. It is not committed. Forward slashes again:

```
storeFile=C:/Users/<you>/keys/majula-release.keystore
storePassword=<the keystore password>
keyAlias=majula
keyPassword=<the key password>
```

### Each release

The version lives in `package.json` alone. The APK's versionName is that string and its
versionCode is derived from it, and the release is tagged with `v` plus that string, so
Obtainium can compare the two.

```
npm version patch --no-git-tag-version
git commit -am "Release 0.1.1"
git push
npm run release:publish
```

`npm run release:publish` builds the signed APK into `release/` and creates the GitHub
release for it. It stops before publishing if the key is missing, the tree has
uncommitted changes, GitHub does not have the commit, or that version is already
released. `npm run release:apk` builds the same APK without publishing it, and
`npm run install:release` puts it on a phone connected over USB.

### On the phone

In Obtainium, **Add app** with `https://github.com/Gativrek/majula`. The defaults work.

A phone that has a build from `npm run apk` has one signed with this computer's debug
key, and Android refuses the release over it. Switch it once: **Export** from Backup,
copy the export off the phone, uninstall Majula, install it from Obtainium, then
**Import** the export. Updates after that install over it and keep the data.

---

## Repository layout

| Directory | What is in it |
|---|---|
| `src/lib/` | Logger, errors, branded time types, id generation. |
| `src/data/` | Every SQL statement, the migrations, payload validation, the type union. |
| `src/services/` | Orchestration the UI may call: filesystem, export and import. |
| `src/ui/` | Preact components, the theme, the motion. |
| `test/` | Node's test runner, over a `node:sqlite` driver and an in-memory file store. |
| `android/` | The Capacitor Android project. |

Layering runs one way: UI to service to data. The UI issues no SQL, touches no files and
parses no payload.

**A note on the comments.** This is a spec-driven project, and the code says so: comments
cite `SPECS §4.1`, `CODESTYLE §10`, or a module's numbered acceptance criteria rather than
restating the reasoning. Those documents are the owner's working notes and are not
published here, so the citations are not links you can follow. What they point at is
usually recoverable from the sentence around them — each one says why the code does what
it does, which was the point of writing them down.

---

## Status

Version 1.0. Every module described above is built and verified on the phone — every
module spec ends in a list of observable checks, run on the device rather than asserted.
That includes the latest work: the list redesign, clearing the Done fold in one action,
the per-category colours and motion, swiping between modules, Share, and export, import
and Restore through the folder picker.

---

## License

MIT. See `LICENSE`.
