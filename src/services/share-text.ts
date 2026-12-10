/**
 * What entries become as plain text when they leave the phone (`services/share-out.ts`).
 * Pure, so the format is a test rather than a guess at what lands on the computer.
 */

import type { Item } from '../data/types.ts';

/** What one entry becomes as text: its title, then its body and its link if it has them. */
export function entryText(item: Pick<Item, 'title' | 'body' | 'url'>): string {
  return [item.title, item.body, item.url]
    .filter((part): part is string => part !== null && part.trim() !== '')
    .join('\n');
}

/** Several entries, a blank line between each, so a note's own lines stay together. */
export function entriesText(items: readonly Pick<Item, 'title' | 'body' | 'url'>[]): string {
  return items.map(entryText).join('\n\n');
}
