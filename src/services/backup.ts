/**
 * Export and import (SPECS §5). Required, not optional: ADR-003 keeps everything on
 * one phone, so this is the only thing between the owner and total data loss.
 *
 * GATE E1 closed on a DIRECTORY container: `Majula/majula-export.json` beside a
 * `Majula/pdfs/` directory, in user-accessible storage. No zip, so no new dependency
 * and no new ADR. The `pdfs/` directory is created from Phase 1 even though nothing
 * attaches a PDF until Phase 5, so the container never changes format.
 */

import { applyRestore, dumpTables, prepareRestore } from '../data/dump.ts';
import type { SqlDriver } from '../data/driver.ts';
import {
  readSchemaVersion,
  resetSchema,
  runMigrations,
  TARGET_SCHEMA_VERSION,
} from '../data/migrations.ts';
import { tableColumnsForVersion } from '../data/tables.ts';
import { InvariantError, ValidationError } from '../lib/errors.ts';
import { log } from '../lib/logger.ts';
import type { Clock } from '../lib/time.ts';
import { nowTimestamp, systemClock } from '../lib/time.ts';
import type { FileStore, StorageRoot } from './files.ts';
import { EXPORT_DIRECTORY, EXPORT_FILE_NAME, EXPORT_PDF_DIRECTORY } from './files.ts';

/** Identifies the file as ours before anything tries to read it as a database. */
export const EXPORT_FORMAT = 'majula-export';

export interface ExportEnvelope {
  format: typeof EXPORT_FORMAT;
  schema_version: number;
  exported_at: string;
  pdfs_included: boolean;
  tables: Record<string, unknown>;
}

export interface ExportOptions {
  /** SPECS §5: PDFs are included by default; this is the flag that leaves them out. */
  includePdfs?: boolean;
  clock?: Clock;
  /**
   * Where the container is written. On the device Export writes to `staging` and the
   * owner then picks the folder it is copied to (`services/backup-folder.ts`), because a
   * reinstalled app may not overwrite the export a previous install left in Documents.
   */
  to?: StorageRoot;
}

export interface ExportResult {
  path: string;
  schemaVersion: number;
  pdfsIncluded: boolean;
  pdfCount: number;
}

function exportPath(...parts: string[]): string {
  return [EXPORT_DIRECTORY, ...parts].join('/');
}

async function copyAttachedPdfs(files: FileStore, to: StorageRoot): Promise<number> {
  const source = EXPORT_PDF_DIRECTORY;
  if (!(await files.exists('private', source))) {
    log.info('export.no_pdf_directory', {});
    return 0;
  }
  const names = await files.listDirectory('private', source);
  for (const name of names) {
    await files.copyFile(
      { root: 'private', path: `${source}/${name}` },
      { root: to, path: exportPath(EXPORT_PDF_DIRECTORY, name) },
    );
  }
  return names.length;
}

/**
 * Write the full export container to user-accessible storage.
 *
 * @returns where it was written and what went into it.
 */
export async function exportDatabase(
  driver: SqlDriver,
  files: FileStore,
  options: ExportOptions = {},
): Promise<ExportResult> {
  const includePdfs = options.includePdfs ?? true;
  const clock = options.clock ?? systemClock;
  const to = options.to ?? 'export';

  const schemaVersion = await readSchemaVersion(driver);
  const columns = tableColumnsForVersion(schemaVersion);
  if (columns === null) {
    throw new InvariantError(`no table registry for schema_version ${schemaVersion}`);
  }

  await files.ensureDirectory(to, EXPORT_DIRECTORY);
  await files.ensureDirectory(to, exportPath(EXPORT_PDF_DIRECTORY));

  const envelope: ExportEnvelope = {
    format: EXPORT_FORMAT,
    schema_version: schemaVersion,
    exported_at: nowTimestamp(clock),
    pdfs_included: includePdfs,
    tables: await dumpTables(driver, columns),
  };

  await files.writeText(to, exportPath(EXPORT_FILE_NAME), JSON.stringify(envelope));

  const pdfCount = includePdfs ? await copyAttachedPdfs(files, to) : 0;
  log.info('export.done', { schemaVersion, pdfsIncluded: includePdfs, pdfCount });

  return {
    path: exportPath(EXPORT_FILE_NAME),
    schemaVersion,
    pdfsIncluded: includePdfs,
    pdfCount,
  };
}

/**
 * Validate an export file's envelope. An import is untrusted input (CODESTYLE §9).
 *
 * @throws {ValidationError} when the file is not an export of a version this build
 * can read.
 */
export function parseEnvelope(text: string): ExportEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new ValidationError('export file is not valid JSON', { subject: 'import' }, { cause });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError('export file is not an object', { subject: 'import' });
  }
  const raw = parsed as Record<string, unknown>;
  if (raw.format !== EXPORT_FORMAT) {
    throw new ValidationError(`not a ${EXPORT_FORMAT} file`, { subject: 'import' });
  }
  if (typeof raw.schema_version !== 'number' || !Number.isInteger(raw.schema_version)) {
    throw new ValidationError('export file has no integer schema_version', { subject: 'import' });
  }
  if (typeof raw.tables !== 'object' || raw.tables === null || Array.isArray(raw.tables)) {
    throw new ValidationError('export file has no tables object', { subject: 'import' });
  }
  return {
    format: EXPORT_FORMAT,
    schema_version: raw.schema_version,
    exported_at: typeof raw.exported_at === 'string' ? raw.exported_at : '',
    pdfs_included: raw.pdfs_included === true,
    tables: raw.tables as Record<string, unknown>,
  };
}

/**
 * Where the database is saved just before an import replaces it, in the app's private
 * storage: always writable, whatever a previous install left in Documents, and reachable
 * from the Backup panel's Restore rather than through a file manager.
 */
export const SNAPSHOT_DIRECTORY = 'before-import';
const SNAPSHOT_PREFIX = 'majula-before-import-';
/** Enough to step back past a mistaken import or two, without filling storage. */
export const SNAPSHOTS_KEPT = 3;

/**
 * An import failed after the old data was already cleared. The data from just before it
 * is in `snapshot`, and {@link restoreSnapshot} puts it back.
 */
export class ImportInterruptedError extends Error {
  override readonly name = 'ImportInterruptedError';
  readonly snapshot: string;

  constructor(snapshot: string, options: { cause: unknown }) {
    const reason = options.cause instanceof Error ? options.cause.message : String(options.cause);
    super(`import stopped partway (${reason})`, options);
    this.snapshot = snapshot;
  }
}

function snapshotPath(name: string): string {
  return `${SNAPSHOT_DIRECTORY}/${name}`;
}

/**
 * Save the database as it is, data only, in the export envelope. PDFs stay out: import
 * never deletes the copies in private storage, so they are still there afterwards.
 *
 * @returns the snapshot's file name.
 */
async function writeSnapshot(driver: SqlDriver, files: FileStore, clock: Clock): Promise<string> {
  const schemaVersion = await readSchemaVersion(driver);
  const columns = tableColumnsForVersion(schemaVersion);
  if (columns === null) {
    throw new InvariantError(`no table registry for schema_version ${schemaVersion}`);
  }
  const exportedAt = nowTimestamp(clock);
  const envelope: ExportEnvelope = {
    format: EXPORT_FORMAT,
    schema_version: schemaVersion,
    exported_at: exportedAt,
    pdfs_included: false,
    tables: await dumpTables(driver, columns),
  };
  // ISO time with the colons swapped out: sorts by name, and is a legal file name anywhere.
  const name = `${SNAPSHOT_PREFIX}${exportedAt.replace(/:/g, '-')}.json`;
  await files.ensureDirectory('private', SNAPSHOT_DIRECTORY);
  await files.writeText('private', snapshotPath(name), JSON.stringify(envelope));
  log.info('import.snapshot_written', { name });
  return name;
}

/** The saved snapshots, newest first. */
export async function listSnapshots(files: FileStore): Promise<string[]> {
  if (!(await files.exists('private', SNAPSHOT_DIRECTORY))) return [];
  const names = await files.listDirectory('private', SNAPSHOT_DIRECTORY);
  return names
    .filter((name) => name.startsWith(SNAPSHOT_PREFIX) && name.endsWith('.json'))
    .sort()
    .reverse();
}

/**
 * Delete all but the newest {@link SNAPSHOTS_KEPT}. A snapshot that will not delete is
 * left for next time: tidying up never fails an import that already succeeded.
 */
async function pruneSnapshots(files: FileStore): Promise<void> {
  const stale = (await listSnapshots(files)).slice(SNAPSHOTS_KEPT);
  for (const name of stale) {
    try {
      await files.deleteFile('private', snapshotPath(name));
    } catch (error) {
      log.warn('import.snapshot_not_pruned', {
        name,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export interface ImportResult {
  fromSchemaVersion: number;
  toSchemaVersion: number;
  restoredRows: number;
  restoredPdfs: number;
}

async function restoreAttachedPdfs(files: FileStore, from: StorageRoot): Promise<number> {
  const source = exportPath(EXPORT_PDF_DIRECTORY);
  if (!(await files.exists(from, source))) {
    log.info('import.no_pdf_directory', {});
    return 0;
  }
  const names = await files.listDirectory(from, source);
  await files.ensureDirectory('private', EXPORT_PDF_DIRECTORY);
  for (const name of names) {
    await files.copyFile(
      { root: from, path: `${source}/${name}` },
      { root: 'private', path: `${EXPORT_PDF_DIRECTORY}/${name}` },
    );
  }
  return names.length;
}

/**
 * Put back the data saved just before an earlier import. It goes through the same path
 * as an import, so the data being replaced is itself saved first.
 */
export async function restoreSnapshot(
  driver: SqlDriver,
  files: FileStore,
  name: string,
  options: { clock?: Clock } = {},
): Promise<ImportResult> {
  return replaceDatabase(driver, files, 'private', snapshotPath(name), options.clock);
}

/**
 * Replace the database with the contents of the export container.
 *
 * `from` is where the container is: in Documents where Export wrote it, or `staging`,
 * where the folder the owner picked was copied (`services/backup-folder.ts`). Both hold it
 * at the same relative paths.
 *
 * Refuses an export written by a newer build, and migrates an older one forward
 * after restoring it at its own version (SPECS §5).
 *
 * @throws {InvariantError} when the export is ahead of this build.
 */
export async function importDatabase(
  driver: SqlDriver,
  files: FileStore,
  from: StorageRoot = 'export',
  options: { clock?: Clock } = {},
): Promise<ImportResult> {
  return replaceDatabase(driver, files, from, exportPath(EXPORT_FILE_NAME), options.clock);
}

/**
 * Save the current data, then replace it with the envelope at `from`/`path`.
 *
 * @throws {ImportInterruptedError} when it fails after the old data was cleared.
 */
async function replaceDatabase(
  driver: SqlDriver,
  files: FileStore,
  from: StorageRoot,
  path: string,
  clock: Clock = systemClock,
): Promise<ImportResult> {
  const text = await files.readText(from, path);
  const envelope = parseEnvelope(text);

  if (envelope.schema_version > TARGET_SCHEMA_VERSION) {
    log.error('import.refused_newer', {
      from: envelope.schema_version,
      target: TARGET_SCHEMA_VERSION,
    });
    throw new InvariantError(
      `export schema_version ${envelope.schema_version} is newer than this build ` +
        `(${TARGET_SCHEMA_VERSION})`,
    );
  }

  const columns = tableColumnsForVersion(envelope.schema_version);
  if (columns === null) {
    throw new ValidationError(`no table registry for schema_version ${envelope.schema_version}`, {
      subject: 'import',
    });
  }

  // Validate the whole file before destroying anything. The rebuild below drops the
  // existing schema, so a malformed export that got that far would be data loss rather
  // than a refused import.
  const prepared = prepareRestore(columns, envelope.tables);

  // Nothing has changed yet. If the snapshot cannot be written the import stops here,
  // because past this point the only copy of the current data would be the one being
  // dropped.
  const snapshot = await writeSnapshot(driver, files, clock);

  // Rebuild the schema at the export's own version before putting its rows back. An
  // older export was written against an older shape, and the migrations that follow are
  // what carry it forward; pouring old rows straight into the current schema would skip
  // every transformation those migrations exist to perform. Re-running a migration over
  // a schema that already holds its objects would fail on the second CREATE anyway.
  let restoredRows: number;
  let toSchemaVersion: number;
  try {
    await resetSchema(driver);
    await runMigrations(driver, envelope.schema_version);
    restoredRows = await applyRestore(driver, prepared);
    toSchemaVersion = await runMigrations(driver);
  } catch (cause) {
    log.error('import.interrupted', { snapshot });
    throw new ImportInterruptedError(snapshot, { cause });
  }

  // The rows are in. A PDF that fails to copy is reported, not unwound: the data is
  // already the imported data, and the snapshot is there if it should not be.
  const restoredPdfs = envelope.pdfs_included ? await restoreAttachedPdfs(files, from) : 0;
  await pruneSnapshots(files);
  if (!envelope.pdfs_included) {
    log.info('import.data_only_export', {});
  }

  log.info('import.done', {
    from: envelope.schema_version,
    to: toSchemaVersion,
    rows: restoredRows,
    pdfs: restoredPdfs,
  });

  return {
    fromSchemaVersion: envelope.schema_version,
    toSchemaVersion,
    restoredRows,
    restoredPdfs,
  };
}
