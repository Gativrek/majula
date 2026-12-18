import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ItemStore } from '../src/data/items.ts';
import { runMigrations, TARGET_SCHEMA_VERSION } from '../src/data/migrations.ts';
import { setTags } from '../src/data/tags.ts';
import type { SqlDriver } from '../src/data/driver.ts';
import { dumpTables } from '../src/data/dump.ts';
import { tableColumnsForVersion } from '../src/data/tables.ts';
import {
  exportDatabase,
  ImportInterruptedError,
  importDatabase,
  listSnapshots,
  restoreSnapshot,
  SNAPSHOT_DIRECTORY,
  SNAPSHOTS_KEPT,
  parseEnvelope,
  EXPORT_FORMAT,
} from '../src/services/backup.ts';
import { EXPORT_DIRECTORY, EXPORT_FILE_NAME } from '../src/services/files.ts';
import { setLogLevel } from '../src/lib/logger.ts';
import { openTestDatabase } from './support/driver-node.ts';
import { createMemoryFileStore } from './support/files-memory.ts';

setLogLevel('error');

const EXPORT_JSON = `${EXPORT_DIRECTORY}/${EXPORT_FILE_NAME}`;

function sequentialIds(prefix: number): () => string {
  let next = 0;
  return function nextId() {
    next += 1;
    return `00000000-0000-4000-8000-${String(prefix)}${String(next).padStart(11, '0')}`;
  };
}

async function freshDatabase(idPrefix = 1) {
  const driver = openTestDatabase();
  await runMigrations(driver);
  const store = new ItemStore(driver, {
    clock: () => new Date('2026-09-21T12:00:00.000Z'),
    newId: sequentialIds(idPrefix),
  });
  return { driver, store };
}

describe('export and import', function backupSuite() {
  it('writes the container GATE E1 chose: a JSON file beside a pdfs directory', async function container() {
    const { driver, store } = await freshDatabase();
    const files = createMemoryFileStore();
    await store.create({ type: 'note', title: 'Anything' });

    const result = await exportDatabase(driver, files);
    assert.equal(result.path, EXPORT_JSON);
    assert.equal(result.schemaVersion, TARGET_SCHEMA_VERSION);
    assert.equal(result.pdfsIncluded, true);
    assert.ok(await files.exists('export', `${EXPORT_DIRECTORY}/pdfs`));
    await driver.close();
  });

  it('survives a full round trip through a wiped device', async function roundTrip() {
    const source = await freshDatabase(1);
    const files = createMemoryFileStore();

    const note = await source.store.create({ type: 'note', title: 'Idea: RRT reuse' });
    await setTags(source.driver, note.id, ['pesquisa']);
    const todo = await source.store.create({ type: 'todo', title: 'Renew bus card' });
    await source.store.update(todo.id, { done: true });
    const doomed = await source.store.create({ type: 'note', title: 'Soft deleted' });
    await source.store.softDelete(doomed.id);

    await exportDatabase(source.driver, files);
    await source.driver.close();

    // A fresh install: new database, same export directory.
    const restored = await freshDatabase(2);
    const result = await importDatabase(restored.driver, files);

    assert.equal(result.fromSchemaVersion, TARGET_SCHEMA_VERSION);
    assert.equal(result.toSchemaVersion, TARGET_SCHEMA_VERSION);

    const live = await restored.store.list();
    assert.deepEqual(
      live.map((item) => item.title).sort(),
      ['Idea: RRT reuse', 'Renew bus card'],
      'live rows come back',
    );
    assert.equal(live.find((item) => item.type === 'todo')?.done, true, 'done flags survive');
    assert.equal(
      (await restored.store.listDeleted()).length,
      1,
      'a soft-deleted row is still recoverable after a restore',
    );

    const tags = await restored.driver.query<{ tag: string }>('SELECT tag FROM tags');
    assert.deepEqual(
      tags.map((row) => row.tag),
      ['pesquisa'],
    );
    await restored.driver.close();
  });

  it('replaces rather than merges', async function replaceNotMerge() {
    const source = await freshDatabase(1);
    const files = createMemoryFileStore();
    await source.store.create({ type: 'note', title: 'From the export' });
    await exportDatabase(source.driver, files);
    await source.driver.close();

    const target = await freshDatabase(2);
    await target.store.create({ type: 'note', title: 'Already on this phone' });
    await importDatabase(target.driver, files);

    const titles = (await target.store.list()).map((item) => item.title);
    assert.deepEqual(titles, ['From the export'], 'SPECS §5: import replaces, never merges');
    await target.driver.close();
  });

  it('omits PDFs when the exclude flag is set, and says so in the envelope', async function dataOnly() {
    const { driver, store } = await freshDatabase();
    const files = createMemoryFileStore();
    files.put('private', 'pdfs/abc.pdf', 'pretend-pdf');
    await store.create({ type: 'note', title: 'Anything' });

    const result = await exportDatabase(driver, files, { includePdfs: false });
    assert.equal(result.pdfCount, 0);
    assert.ok(!files.paths('export').includes(`${EXPORT_DIRECTORY}/pdfs/abc.pdf`));

    const envelope = parseEnvelope(await files.readText('export', EXPORT_JSON));
    assert.equal(envelope.pdfs_included, false);
    await driver.close();
  });

  it('carries attached PDFs by default and restores them on import', async function withPdfs() {
    const source = await freshDatabase(1);
    const files = createMemoryFileStore();
    files.put('private', 'pdfs/abc.pdf', 'pretend-pdf');
    await source.store.create({
      type: 'reading',
      title: 'Tightly coupled GNSS/INS review',
      payload: { pdf_path: 'pdfs/abc.pdf', page_count: 14, last_page: 6 },
    });

    const exported = await exportDatabase(source.driver, files);
    assert.equal(exported.pdfCount, 1);
    await source.driver.close();

    // ADR-004: the app's copy is often the only copy, so wipe it before importing.
    await files.deleteFile('private', 'pdfs/abc.pdf');

    const restored = await freshDatabase(2);
    const result = await importDatabase(restored.driver, files);
    assert.equal(result.restoredPdfs, 1);
    assert.equal(await files.readText('private', 'pdfs/abc.pdf'), 'pretend-pdf');

    const reading = (await restored.store.list())[0];
    assert.equal(reading?.type, 'reading');
    assert.equal(reading?.type === 'reading' ? reading.payload.last_page : null, 6);
    await restored.driver.close();
  });

  it('imports a picked folder from staging, where Documents is unreadable', async function staged() {
    // After a reinstall the app may not read the export in Documents, so the folder the
    // owner picks is copied into the cache first (services/backup-folder.ts).
    const source = await freshDatabase(1);
    const exported = createMemoryFileStore();
    exported.put('private', 'pdfs/abc.pdf', 'pretend-pdf');
    await source.store.create({
      type: 'reading',
      title: 'Kept across a reinstall',
      payload: { pdf_path: 'pdfs/abc.pdf', page_count: 14, last_page: 6 },
    });
    await exportDatabase(source.driver, exported);
    await source.driver.close();

    const files = createMemoryFileStore();
    files.put('staging', EXPORT_JSON, await exported.readText('export', EXPORT_JSON));
    files.put('staging', `${EXPORT_DIRECTORY}/pdfs/abc.pdf`, 'pretend-pdf');

    const restored = await freshDatabase(2);
    const result = await importDatabase(restored.driver, files, 'staging');
    assert.equal(result.restoredRows > 0, true);
    assert.equal(result.restoredPdfs, 1);
    assert.equal(await files.readText('private', 'pdfs/abc.pdf'), 'pretend-pdf');
    assert.deepEqual(files.paths('export'), [], 'Documents was never touched');
    assert.equal((await restored.store.list())[0]?.title, 'Kept across a reinstall');
    await restored.driver.close();
  });

  it('refuses an export from a newer build', async function refuseNewer() {
    const { driver, store } = await freshDatabase();
    const files = createMemoryFileStore();
    await store.create({ type: 'note', title: 'Anything' });
    await exportDatabase(driver, files);

    const envelope = JSON.parse(await files.readText('export', EXPORT_JSON)) as Record<
      string,
      unknown
    >;
    envelope.schema_version = TARGET_SCHEMA_VERSION + 1;
    await files.writeText('export', EXPORT_JSON, JSON.stringify(envelope));

    await assert.rejects(importDatabase(driver, files), /newer than this build/);
    await driver.close();
  });

  it('leaves the database untouched when the file is rejected', async function atomicFailure() {
    const { driver, store } = await freshDatabase();
    const files = createMemoryFileStore();
    await store.create({ type: 'note', title: 'Still here' });

    await files.writeText(
      'export',
      EXPORT_JSON,
      JSON.stringify({
        format: EXPORT_FORMAT,
        schema_version: TARGET_SCHEMA_VERSION,
        tables: { items: [{ id: 'x', not_a_column: 1 }] },
      }),
    );

    await assert.rejects(importDatabase(driver, files), /unexpected column/);
    assert.equal((await store.list()).length, 1, 'a rejected import rolls back');
    await driver.close();
  });

  it('rejects a file that is not one of ours', async function notOurs() {
    const { driver } = await freshDatabase();
    const files = createMemoryFileStore();
    await files.writeText('export', EXPORT_JSON, JSON.stringify({ hello: 'world' }));
    await assert.rejects(importDatabase(driver, files), /not a majula-export file/);
    await driver.close();
  });
});

/** Every row in the database, for comparing before and after. */
async function everything(driver: SqlDriver) {
  const columns = tableColumnsForVersion(TARGET_SCHEMA_VERSION);
  assert.ok(columns);
  return dumpTables(driver, columns);
}

/** A clock that moves on a minute each time it is read, so snapshot names differ. */
function tickingClock(): () => Date {
  let minutes = 0;
  return function tick() {
    minutes += 1;
    return new Date(Date.UTC(2026, 11, 18, 9, minutes));
  };
}

/** Two databases: the phone's (with `phoneTitle`), and an export from another holding `exportTitle`. */
async function phoneAndExport(phoneTitle: string, exportTitle: string) {
  const files = createMemoryFileStore();
  const other = await freshDatabase(9);
  await other.store.create({ type: 'note', title: exportTitle });
  await exportDatabase(other.driver, files, { includePdfs: false });
  await other.driver.close();

  const phone = await freshDatabase(1);
  await phone.store.create({ type: 'note', title: phoneTitle });
  return { files, phone };
}

describe('the snapshot an import takes first', function snapshotSuite() {
  it('saves exactly the data being replaced', async function snapshotEqualsBefore() {
    const { files, phone } = await phoneAndExport('On the phone', 'From the export');
    await setTags(phone.driver, (await phone.store.list())[0]!.id, ['pc']);
    const before = await everything(phone.driver);

    await importDatabase(phone.driver, files);

    const [name] = await listSnapshots(files);
    assert.ok(name);
    const snapshot = JSON.parse(await files.readText('private', `${SNAPSHOT_DIRECTORY}/${name}`));
    assert.equal(snapshot.format, 'majula-export');
    assert.equal(snapshot.pdfs_included, false);
    assert.deepEqual(snapshot.tables, JSON.parse(JSON.stringify(before)));
    assert.equal((await phone.store.list())[0]?.title, 'From the export');
    await phone.driver.close();
  });

  it('imports over a phone whose entries have tags', async function overTags() {
    // Dropping the old tables once tripped the foreign keys from tags to entries.
    const { files, phone } = await phoneAndExport('Tagged on the phone', 'From the export');
    await setTags(phone.driver, (await phone.store.list())[0]!.id, ['pc', 'casa']);
    await importDatabase(phone.driver, files);
    assert.deepEqual(
      (await phone.store.list()).map((item) => item.title),
      ['From the export'],
    );
    await phone.driver.close();
  });

  it("leaves the owner's export byte for byte as it was", async function exportUntouched() {
    const { files, phone } = await phoneAndExport('On the phone', 'From the export');
    const exportBefore = await files.readText('export', EXPORT_JSON);

    await importDatabase(phone.driver, files);

    assert.equal(await files.readText('export', EXPORT_JSON), exportBefore);
    assert.deepEqual(
      files.paths('export').filter((path) => path.includes('before-import')),
      [],
      'the snapshot is not written beside the export',
    );
    await phone.driver.close();
  });

  it('refuses the import, changing nothing, when the snapshot cannot be written', async function snapshotFails() {
    const { files, phone } = await phoneAndExport('On the phone', 'From the export');
    const before = await everything(phone.driver);
    const failing = {
      ...files,
      async writeText(root: 'export' | 'private' | 'staging', path: string, text: string) {
        if (path.startsWith(SNAPSHOT_DIRECTORY)) throw new Error('disk full');
        return files.writeText(root, path, text);
      },
    };

    await assert.rejects(importDatabase(phone.driver, failing), /disk full/);
    assert.deepEqual(await everything(phone.driver), before);
    await phone.driver.close();
  });

  it('can put the data back after an import that stopped partway', async function interrupted() {
    const { files, phone } = await phoneAndExport('On the phone', 'From the export');
    const before = await everything(phone.driver);

    // The restore's first INSERT fails, after the schema was already dropped.
    let breaking = true;
    const flaky: SqlDriver = {
      ...phone.driver,
      executeScript: (sql) => phone.driver.executeScript(sql),
      query: (sql, params) => phone.driver.query(sql, params),
      transaction: (work) => phone.driver.transaction(work),
      close: () => phone.driver.close(),
      async run(sql, params) {
        if (breaking && sql.startsWith('INSERT INTO "items"')) throw new Error('killed');
        return phone.driver.run(sql, params);
      },
    };

    const error = await importDatabase(flaky, files).then(
      () => assert.fail('the import should have stopped'),
      (thrown: unknown) => thrown,
    );
    assert.ok(error instanceof ImportInterruptedError);
    assert.match(error.message, /killed/);
    assert.notDeepEqual(await everything(phone.driver), before, 'the data really was lost');

    breaking = false;
    await restoreSnapshot(phone.driver, files, error.snapshot);
    assert.deepEqual(await everything(phone.driver), before);
    await phone.driver.close();
  });

  it(`keeps only the newest ${SNAPSHOTS_KEPT}`, async function pruned() {
    const { files, phone } = await phoneAndExport('On the phone', 'From the export');
    const clock = tickingClock();
    for (let round = 0; round < SNAPSHOTS_KEPT + 2; round += 1) {
      await importDatabase(phone.driver, files, 'export', { clock });
    }
    const kept = await listSnapshots(files);
    assert.equal(kept.length, SNAPSHOTS_KEPT);
    assert.ok(kept[0]! > kept[1]!, 'newest first');
    await phone.driver.close();
  });

  it('undoes an import with Restore, and Restore again undoes that', async function undo() {
    const { files, phone } = await phoneAndExport('On the phone', 'From the export');
    const clock = tickingClock();
    await importDatabase(phone.driver, files, 'export', { clock });
    assert.equal((await phone.store.list())[0]?.title, 'From the export');

    await restoreSnapshot(phone.driver, files, (await listSnapshots(files))[0]!, { clock });
    assert.equal((await phone.store.list())[0]?.title, 'On the phone');

    await restoreSnapshot(phone.driver, files, (await listSnapshots(files))[0]!, { clock });
    assert.equal((await phone.store.list())[0]?.title, 'From the export');
    await phone.driver.close();
  });
});
