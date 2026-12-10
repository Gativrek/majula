/**
 * Sending entries off the phone through Android's share sheet: a note to work on at the
 * computer, or everything under a tag (`ShareOutPlugin.java`). The owner picks where it
 * goes — Quick Share to the PC, email, a chat with oneself — so the app stays without a
 * network, a server or sync (README, What it deliberately does not do).
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { StorageError } from '../lib/errors.ts';

interface ShareOutPlugin {
  send(options: { text: string; subject?: string }): Promise<void>;
}

const ShareOut = registerPlugin<ShareOutPlugin>('ShareOut');

/**
 * Open the share sheet with `text`. Without the plugin — a desktop browser — the text goes
 * to the clipboard instead, which is what sharing would have been for.
 *
 * @throws {StorageError} when neither is possible.
 */
export async function shareText(text: string, subject: string): Promise<void> {
  try {
    if (Capacitor.isPluginAvailable('ShareOut')) {
      await ShareOut.send({ text, subject });
      return;
    }
    await navigator.clipboard.writeText(text);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new StorageError(reason, { operation: 'shareText' }, { cause });
  }
}
