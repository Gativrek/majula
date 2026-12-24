/**
 * To-dos ticked on the computer. The desktop viewer writes `majula-from-pc.json` beside
 * the folder copy, and this applies it. Each side only ever writes its own file, so a sync
 * tool never meets two versions of one file.
 *
 * Every tick has an id and is applied once: the ids already handled go back out in the
 * folder copy (`pc_applied`), and the viewer then drops those ticks from its file. All a
 * tick can do is set `done` on a live to-do; anything else in the file is ignored.
 */

import type { Item, ItemPatch } from '../data/types.ts';
import { isId } from '../lib/ids.ts';

export const PC_TICKS_FILE = 'majula-from-pc.json';
export const PC_TICKS_FORMAT = 'majula-from-pc';

export interface PcTick {
  id: string;
  item: string;
  done: boolean;
}

interface TickTarget {
  get(id: string): Promise<Item | null>;
  update(id: string, patch: ItemPatch): Promise<Item>;
}

/** @returns null when the file is not whole or not ours: it is read again next time. */
export function parsePcTicks(text: string): PcTick[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const file = parsed as { format?: unknown; ticks?: unknown };
  if (file.format !== PC_TICKS_FORMAT || !Array.isArray(file.ticks)) return null;
  const ticks: PcTick[] = [];
  for (const entry of file.ticks as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { id, item, done } = entry as Record<string, unknown>;
    if (isId(id) && isId(item) && typeof done === 'boolean') ticks.push({ id, item, done });
  }
  return ticks;
}

/**
 * Apply the ticks not in `applied`, in the order they were made.
 *
 * @returns the ids handled that are still in the file, and whether any to-do changed. An id
 *   the viewer has dropped is forgotten here too, so the list never grows.
 */
export async function applyPcTicks(
  items: TickTarget,
  ticks: readonly PcTick[],
  applied: readonly string[],
): Promise<{ applied: string[]; changed: boolean }> {
  const handled = new Set(applied);
  let changed = false;
  for (const tick of ticks) {
    if (handled.has(tick.id)) continue;
    const item = await items.get(tick.item);
    // Deleted on the phone meanwhile, or not a to-do: nothing to change, but it is handled.
    if (item !== null && item.type === 'todo' && item.done !== tick.done) {
      await items.update(item.id, { done: tick.done });
      changed = true;
    }
    handled.add(tick.id);
  }
  return { applied: [...new Set(ticks.map((t) => t.id))].filter((id) => handled.has(id)), changed };
}
