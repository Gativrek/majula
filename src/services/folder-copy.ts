/**
 * An up-to-date copy of the data in a folder the owner picks once, for the desktop viewer
 * (`FolderCopyPlugin.java`). One way, out of the phone: nothing is ever read back.
 *
 * The file is an ordinary data-only export envelope under its own name, so it never
 * replaces a full export with its PDFs. It is written when the app opens and each time it
 * is left, and skipped when nothing changed since the last copy.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { StorageError } from '../lib/errors.ts';
import { log } from '../lib/logger.ts';
import { buildEnvelope } from './backup.ts';
import type { AppContext } from './database.ts';

export const FOLDER_COPY_FILE = 'majula-live.json';
const ENABLED_KEY = 'majula.folder_copy';

interface FolderCopyPlugin {
  pick(): Promise<unknown>;
  write(options: { name: string; text: string }): Promise<void>;
  forget(): Promise<void>;
}

const FolderCopy = registerPlugin<FolderCopyPlugin>('FolderCopy');

export function folderCopyAvailable(): boolean {
  return Capacitor.isPluginAvailable('FolderCopy');
}

export function folderCopyEnabled(): boolean {
  return localStorage.getItem(ENABLED_KEY) === '1';
}

let lastCopied: string | null = null;

/** @throws {StorageError} when the folder cannot be written. */
export async function writeFolderCopy(context: AppContext): Promise<void> {
  const envelope = await buildEnvelope(context.driver, false);
  const tables = JSON.stringify(envelope.tables);
  if (tables === lastCopied) return;
  try {
    await FolderCopy.write({ name: FOLDER_COPY_FILE, text: JSON.stringify(envelope) });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new StorageError(reason, { operation: 'writeFolderCopy' }, { cause });
  }
  lastCopied = tables;
  log.info('folder_copy.done', { schemaVersion: envelope.schema_version });
}

/** @returns false when the owner closed the picker. */
export async function enableFolderCopy(context: AppContext): Promise<boolean> {
  const result = await FolderCopy.pick();
  const picked =
    typeof result === 'object' && result !== null && (result as { picked?: unknown }).picked;
  if (picked !== true) return false;
  lastCopied = null;
  await writeFolderCopy(context);
  localStorage.setItem(ENABLED_KEY, '1');
  return true;
}

export async function disableFolderCopy(): Promise<void> {
  localStorage.removeItem(ENABLED_KEY);
  await FolderCopy.forget();
}

/** Copy now, and again each time the app is left. @returns the function that stops it. */
export function startFolderCopy(context: AppContext): () => void {
  async function copy(): Promise<void> {
    if (!folderCopyAvailable() || !folderCopyEnabled()) return;
    try {
      await writeFolderCopy(context);
    } catch (error) {
      log.warn('folder_copy.failed', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  function onVisibilityChange(): void {
    if (document.visibilityState === 'hidden') void copy();
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  void copy();
  return function stop() {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
