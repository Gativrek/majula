import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ItemStore } from '../src/data/items.ts';
import { runMigrations } from '../src/data/migrations.ts';
import { setLogLevel } from '../src/lib/logger.ts';
import { applyPcTicks, parsePcTicks, PC_TICKS_FORMAT } from '../src/services/pc-ticks.ts';
import { openTestDatabase } from './support/driver-node.ts';

setLogLevel('error');

const TICK_1 = '11111111-1111-4111-8111-111111111111';
const TICK_2 = '22222222-2222-4222-8222-222222222222';

async function store() {
  const driver = openTestDatabase();
  await runMigrations(driver);
  return new ItemStore(driver);
}

describe('ticks from the computer', function pcTicksSuite() {
  it('applies a tick once, so unticking on the phone afterwards stands', async function once() {
    const items = await store();
    const todo = await items.create({ type: 'todo', title: 'Buy batteries' });
    const ticks = [{ id: TICK_1, item: todo.id, done: true }];

    const first = await applyPcTicks(items, ticks, []);
    assert.deepEqual(first, { applied: [TICK_1], changed: true });
    assert.equal((await items.get(todo.id))?.done, true);

    await items.update(todo.id, { done: false });
    const second = await applyPcTicks(items, ticks, first.applied);
    assert.deepEqual(second, { applied: [TICK_1], changed: false });
    assert.equal((await items.get(todo.id))?.done, false);
  });

  it('applies a tick and its undo in order', async function undo() {
    const items = await store();
    const todo = await items.create({ type: 'todo', title: 'Call' });
    const ticks = [
      { id: TICK_1, item: todo.id, done: true },
      { id: TICK_2, item: todo.id, done: false },
    ];
    await applyPcTicks(items, ticks, []);
    assert.equal((await items.get(todo.id))?.done, false);
  });

  it('leaves notes and deleted to-dos alone, and still counts the tick as handled', async function guarded() {
    const items = await store();
    const note = await items.create({ type: 'note', title: 'Note' });
    const gone = await items.create({ type: 'todo', title: 'Gone' });
    await items.softDelete(gone.id);
    const result = await applyPcTicks(
      items,
      [
        { id: TICK_1, item: note.id, done: true },
        { id: TICK_2, item: gone.id, done: true },
      ],
      [],
    );
    assert.deepEqual(result, { applied: [TICK_1, TICK_2], changed: false });
    assert.equal((await items.get(note.id))?.done, false);
  });

  it('forgets an id once the viewer has dropped it', async function forgets() {
    const result = await applyPcTicks(await store(), [], [TICK_1]);
    assert.deepEqual(result, { applied: [], changed: false });
  });

  it('refuses a cut-off or foreign file, and skips malformed entries', function parsing() {
    const whole = JSON.stringify({
      format: PC_TICKS_FORMAT,
      ticks: [
        { id: TICK_1, item: TICK_2, done: true, title: 'x' },
        { id: 'x', item: TICK_2, done: true },
        null,
      ],
    });
    assert.deepEqual(parsePcTicks(whole), [{ id: TICK_1, item: TICK_2, done: true }]);
    assert.equal(parsePcTicks(whole.slice(0, 60)), null);
    assert.equal(parsePcTicks('{"format":"majula-export","tables":{}}'), null);
  });
});
