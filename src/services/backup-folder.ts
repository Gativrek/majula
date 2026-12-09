/**
 * Getting at an export this install did not write (SPECS §5), through the in-app
 * BackupFolder plugin (`android/.../BackupFolderPlugin.java`).
 *
 * Android lets an app read a file in Documents only if that same install created it, so
 * after a reinstall, or on a new phone, Import cannot read the export where Export left
 * it. The owner picks the folder in the system picker instead, which needs no permission,
 * and the plugin copies the export and its PDFs into the app's cache — the `staging` root,
 * at the same relative paths — for `importDatabase` to read.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { StorageError } from '../lib/errors.ts';
import type { StorageRoot } from './files.ts';

interface BackupFolderPlugin {
  stage(): Promise<unknown>;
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
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new StorageError(reason, { operation: 'stageBackupFolder' }, { cause });
  }
  // What crosses the bridge is checked before use (CODESTYLE §9).
  const staged =
    typeof result === 'object' && result !== null && (result as { staged?: unknown }).staged;
  return staged === true ? 'staging' : null;
}
