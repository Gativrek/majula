/**
 * Getting at an export this install did not write (SPECS §5), through the in-app
 * BackupFolder plugin (`android/.../BackupFolderPlugin.java`).
 *
 * Android lets an app read a file in Documents only if that same install created it, so
 * after a reinstall, or on a new phone, Import cannot read the export where Export left
 * it. The owner picks the folder in the system picker instead, which needs no permission,
 * and the plugin copies the export and its PDFs into the app's cache — the `staging` root,
 * at the same relative paths — for `importDatabase` to read.
 *
 * Export runs the other way for the same reason: a reinstalled app may not overwrite the
 * export a previous install left in Documents. It writes to `staging`, and the plugin
 * copies that into the folder the owner picks.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { StorageError } from '../lib/errors.ts';
import type { StorageRoot } from './files.ts';
import { EXPORT_DIRECTORY } from './files.ts';

interface BackupFolderPlugin {
  stage(): Promise<unknown>;
  publish(): Promise<unknown>;
  clear(): Promise<void>;
}

function storageError(operation: string, cause: unknown): StorageError {
  const reason = cause instanceof Error ? cause.message : String(cause);
  return new StorageError(reason, { operation }, { cause });
}

const BackupFolder = registerPlugin<BackupFolderPlugin>('BackupFolder');

/**
 * Ask the owner for the folder holding the export and copy it where Import can read it.
 *
 * @returns the root to import from, or null when the owner closed the picker. Without the
 *   plugin — a desktop browser — Import reads Documents directly, as it always has.
 * @throws {StorageError} when the chosen folder holds no export or cannot be read.
 */
export async function stageBackupFolder(): Promise<StorageRoot | null> {
  if (!Capacitor.isPluginAvailable('BackupFolder')) return 'export';
  let result: unknown;
  try {
    result = await BackupFolder.stage();
  } catch (cause) {
    throw storageError('stageBackupFolder', cause);
  }
  // What crosses the bridge is checked before use (CODESTYLE §9).
  const staged =
    typeof result === 'object' && result !== null && (result as { staged?: unknown }).staged;
  return staged === true ? 'staging' : null;
}

/**
 * Write an export through the picker. `write` puts the container in the root it is given;
 * on the device that is `staging`, emptied first, and the owner then picks where it goes.
 *
 * @returns the folder it went to, or null when the owner closed the picker. Without the
 *   plugin — a desktop browser — `write` goes straight to Documents.
 * @throws {StorageError} when the chosen folder cannot be written.
 */
export async function exportThroughFolder(
  write: (to: StorageRoot) => Promise<void>,
): Promise<string | null> {
  if (!Capacitor.isPluginAvailable('BackupFolder')) {
    await write('export');
    return EXPORT_DIRECTORY;
  }
  try {
    await BackupFolder.clear();
  } catch (cause) {
    throw storageError('clearStaging', cause);
  }
  await write('staging');
  let result: unknown;
  try {
    result = await BackupFolder.publish();
  } catch (cause) {
    throw storageError('publishBackupFolder', cause);
  }
  if (typeof result !== 'object' || result === null) return null;
  const record = result as { published?: unknown; folder?: unknown };
  if (record.published !== true) return null;
  return typeof record.folder === 'string' ? record.folder : EXPORT_DIRECTORY;
}
