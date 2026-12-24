/**
 * An up-to-date copy of the data in a folder the owner picks once, for the desktop viewer
 * (`FolderCopyPlugin.java`). The one thing read back is the viewer's list of ticked to-dos
 * (`pc-ticks.ts`), when the app opens or comes back to the front.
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
import { applyPcTicks, parsePcTicks, PC_TICKS_FILE } from './pc-ticks.ts';

export const FOLDER_COPY_FILE = 'majula-live.json';
const ENABLED_KEY = 'majula.folder_copy';
const APPLIED_KEY = 'majula.pc_applied';

interface FolderCopyPlugin {
  pick(): Promise<unknown>;
  write(options: { name: string; text: string }): Promise<void>;
  /** Resolves `{ text: null }` when there is no such file. */
  read(options: { name: string }): Promise<unknown>;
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

function appliedTicks(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(APPLIED_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** @returns whether any to-do changed. */
async function readPcTicks(context: AppContext): Promise<boolean> {
  const result = await FolderCopy.read({ name: PC_TICKS_FILE });
  const text = typeof result === 'object' && result !== null && (result as { text?: unknown }).text;
  const ticks = typeof text === 'string' ? parsePcTicks(text) : null;
  if (ticks === null) return false;
  const { applied, changed } = await applyPcTicks(context.items, ticks, appliedTicks());
  localStorage.setItem(APPLIED_KEY, JSON.stringify(applied));
  if (changed) log.info('pc_ticks.applied', { count: applied.length });
  return changed;
}

/** @throws {StorageError} when the folder cannot be written. */
export async function writeFolderCopy(context: AppContext): Promise<void> {
  const envelope = await buildEnvelope(context.driver, false);
  const applied = appliedTicks();
  const contents = JSON.stringify([envelope.tables, applied]);
  if (contents === lastCopied) return;
  try {
    await FolderCopy.write({
      name: FOLDER_COPY_FILE,
      text: JSON.stringify({ ...envelope, pc_applied: applied }),
    });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new StorageError(reason, { operation: 'writeFolderCopy' }, { cause });
  }
  lastCopied = contents;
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

/**
 * Take in the computer's ticks and copy now, again each time the app comes back, and copy
 * each time it is left. `onChanged` runs when a tick changed a to-do.
 *
 * @returns the function that stops it.
 */
export function startFolderCopy(context: AppContext, onChanged: () => void): () => void {
  async function takeTicks(): Promise<void> {
    if (!folderCopyAvailable() || !folderCopyEnabled()) return;
    try {
      if (await readPcTicks(context)) onChanged();
    } catch (error) {
      log.warn('pc_ticks.failed', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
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
    if (document.visibilityState !== 'hidden') enqueue(takeTicks);
    enqueue(copy);
  }
  // One at a time: a quick leave and return must not apply the same tick twice.
  let queue: Promise<void> = Promise.resolve();
  function enqueue(work: () => Promise<void>): void {
    queue = queue.then(work);
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  enqueue(takeTicks);
  enqueue(copy);
  return function stop() {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
