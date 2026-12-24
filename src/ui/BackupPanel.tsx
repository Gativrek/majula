import { useEffect, useState } from 'react';
import type { AppContext } from '../services/database.ts';
import {
  exportDatabase,
  ImportInterruptedError,
  importDatabase,
  listSnapshots,
  restoreSnapshot,
} from '../services/backup.ts';
import { exportThroughFolder, stageBackupFolder } from '../services/backup-folder.ts';
import {
  disableFolderCopy,
  enableFolderCopy,
  FOLDER_COPY_FILE,
  folderCopyAvailable,
  folderCopyEnabled,
} from '../services/folder-copy.ts';
import { EXPORT_DIRECTORY, EXPORT_FILE_NAME } from '../services/files.ts';
import { Icon } from './Icon.tsx';

/**
 * Export and import (SPECS §5). Purge sits under Deleted (`PurgeButton`).
 *
 * Import replaces the database rather than merging into it, so it asks first, and saves
 * what it replaces: Restore puts that back. A failure says what failed and what to do
 * about it, and never prints a stack trace (CODESTYLE §7).
 */

interface BackupPanelProps {
  context: AppContext;
  onDataChanged: () => Promise<void>;
}

type Status = { kind: 'info' | 'error'; message: string } | null;

/** `majula-before-import-2026-12-18T10-30-00.000Z.json` → when it was saved, readable. */
function snapshotTime(name: string): string {
  const match = /(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2}(?:\.\d+)?)Z/.exec(name);
  if (match === null) return name;
  const when = new Date(`${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`);
  return Number.isNaN(when.getTime())
    ? name
    : when.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function describeFailure(error: unknown): string {
  if (error instanceof Error) return error.message;
  return 'an unknown failure';
}

export function BackupPanel({ context, onDataChanged }: BackupPanelProps) {
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const [copying, setCopying] = useState(folderCopyEnabled);
  const [snapshots, setSnapshots] = useState<string[]>([]);
  /** After an interrupted import, the snapshot that holds the data from before it. */
  const [pendingRestore, setPendingRestore] = useState<string | null>(null);

  async function loadSnapshots(): Promise<void> {
    try {
      setSnapshots(await listSnapshots(context.files));
    } catch {
      setSnapshots([]);
    }
  }

  useEffect(() => {
    void loadSnapshots();
  }, []);

  async function run(label: string, work: () => Promise<string>): Promise<void> {
    setBusy(true);
    setStatus(null);
    try {
      setStatus({ kind: 'info', message: await work() });
    } catch (error) {
      if (error instanceof ImportInterruptedError) {
        await onDataChanged();
        setStatus({
          kind: 'error',
          message:
            `${label} stopped partway (${describeFailure(error.cause)}), so the data on this ` +
            `phone is incomplete. Everything from before is saved: press Restore below to put ` +
            `it back.`,
        });
      } else {
        setStatus({ kind: 'error', message: `${label} failed: ${describeFailure(error)}` });
      }
    } finally {
      await loadSnapshots();
      setBusy(false);
    }
  }

  async function onExport(includePdfs: boolean): Promise<void> {
    await run('Export', async function exportNow() {
      let summary = '';
      // The picker, not a direct write: after a reinstall Android will not let this app
      // overwrite the export a previous install wrote (services/backup-folder.ts).
      const folder = await exportThroughFolder(async function write(to) {
        const result = await exportDatabase(context.driver, context.files, { includePdfs, to });
        const pdfs = includePdfs ? `, ${result.pdfCount} PDF(s)` : ', data only';
        summary = `schema v${result.schemaVersion}${pdfs}`;
      });
      if (folder === null) return 'Nothing exported.';
      return `Exported to ${folder}/${EXPORT_FILE_NAME} (${summary}).`;
    });
  }

  async function onFolderCopy(): Promise<void> {
    await run('Folder copy', async function toggleCopy() {
      if (copying) {
        await disableFolderCopy();
        setCopying(false);
        return 'Folder copy is off. The last copy stays in the folder.';
      }
      if (!(await enableFolderCopy(context))) return 'No folder picked.';
      setCopying(true);
      return `Copied to ${FOLDER_COPY_FILE}. It updates each time you leave the app.`;
    });
  }

  async function onImport(): Promise<void> {
    const confirmed = confirm(
      `Import replaces everything currently on this phone with ` +
        `${EXPORT_DIRECTORY}/${EXPORT_FILE_NAME}. It does not merge. ` +
        `Next, pick the ${EXPORT_DIRECTORY} folder. Continue?`,
    );
    if (!confirmed) return;
    await run('Import', async function importNow() {
      // The picker, not a direct read: after a reinstall Android will not let this app
      // read the export a previous install wrote (services/backup-folder.ts).
      const from = await stageBackupFolder();
      if (from === null) return 'Nothing imported.';
      try {
        const result = await importDatabase(context.driver, context.files, from);
        setPendingRestore(null);
        await onDataChanged();
        return (
          `Imported ${result.restoredRows} row(s) from schema v${result.fromSchemaVersion}, ` +
          `now at v${result.toSchemaVersion}. Restore puts back what was here before.`
        );
      } catch (error) {
        if (error instanceof ImportInterruptedError) setPendingRestore(error.snapshot);
        throw error;
      }
    });
  }

  const restoreTarget = pendingRestore ?? snapshots[0] ?? null;

  async function onRestore(name: string): Promise<void> {
    const confirmed = confirm(
      `Restore replaces everything currently on this phone with the data saved on ` +
        `${snapshotTime(name)}, just before an import. Continue?`,
    );
    if (!confirmed) return;
    await run('Restore', async function restoreNow() {
      // An interrupted restore leaves `pendingRestore` on this same snapshot, to try again.
      setPendingRestore(name);
      const result = await restoreSnapshot(context.driver, context.files, name);
      setPendingRestore(null);
      await onDataChanged();
      return (
        `Restored ${result.restoredRows} row(s) from ${snapshotTime(name)}. ` +
        `What was here is saved in turn, so Restore again undoes this.`
      );
    });
  }

  return (
    <div class="panel">
      <section class="card">
        <div class="card__row">
          <span class="tile tile--accent">
            <Icon name="backup" />
          </span>
          <span class="row__text">
            <span class="row__title">Export</span>
            <span class="row__meta row__meta--wrap">
              {`Documents/${EXPORT_DIRECTORY}/${EXPORT_FILE_NAME}`}, beside a <code>pdfs/</code>{' '}
              folder
            </span>
          </span>
        </div>
        <p class="card__note">
          <Icon name="shield" size={16} />
          Nothing leaves this phone. Losing it loses the data unless it has been exported.
        </p>
        <div class="button-row">
          <button class="button" type="button" disabled={busy} onClick={() => void onExport(true)}>
            Export
          </button>
          <button
            class="button button--quiet"
            type="button"
            disabled={busy}
            onClick={() => void onExport(false)}
          >
            Without PDFs
          </button>
        </div>
      </section>

      {folderCopyAvailable() ? (
        <section class="card">
          <div class="card__row">
            <span class="tile">
              <Icon name="backup" />
            </span>
            <span class="row__text">
              <span class="row__title">Copy for the computer</span>
              <span class="row__meta row__meta--wrap">
                Keeps {FOLDER_COPY_FILE} up to date in a folder you pick, without PDFs. To-dos
                ticked in the desktop viewer are ticked here when Majula opens. Anything that can
                read the folder can read the copy.
              </span>
            </span>
          </div>
          <button
            class="button button--outline"
            type="button"
            disabled={busy}
            onClick={() => void onFolderCopy()}
          >
            {copying ? 'Turn off' : 'Pick a folder'}
          </button>
        </section>
      ) : null}

      <section class="card">
        <div class="card__row">
          <span class="tile">
            <Icon name="restore" />
          </span>
          <span class="row__text">
            <span class="row__title">Import</span>
            <span class="row__meta row__meta--wrap">
              Replaces everything on this phone with the export. It does not merge.
            </span>
          </span>
        </div>
        <button
          class="button button--outline"
          type="button"
          disabled={busy}
          onClick={() => void onImport()}
        >
          Import
        </button>
      </section>

      {restoreTarget === null ? null : (
        <section class="card">
          <div class="card__row">
            <span class="tile">
              <Icon name="restore" />
            </span>
            <span class="row__text">
              <span class="row__title">Before the last import</span>
              <span class="row__meta row__meta--wrap">
                {`Saved ${snapshotTime(restoreTarget)}. Restore puts it back, replacing what is here.`}
              </span>
            </span>
          </div>
          <button
            class="button button--outline"
            type="button"
            disabled={busy}
            onClick={() => void onRestore(restoreTarget)}
          >
            Restore
          </button>
        </section>
      )}

      {status === null ? null : (
        <p class={status.kind === 'error' ? 'banner banner--error' : 'banner banner--info'}>
          {status.message}
        </p>
      )}
    </div>
  );
}
