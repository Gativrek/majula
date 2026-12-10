import { useCallback, useEffect, useRef, useState } from 'react';
import type { Item, ItemOfType, ItemType } from '../data/types.ts';
import type { AppContext } from '../services/database.ts';
import type { HabitState } from '../services/habits.ts';
import { loadHabitStates, toggleHabitToday } from '../services/habits.ts';
import {
  captureItem,
  deleteItem,
  deleteItems,
  listItems,
  loadTagCounts,
  loadTagsFor,
  toggleDone,
} from '../services/items.ts';
import { splitNote } from '../services/notes.ts';
import { shareText } from '../services/share-out.ts';
import { entriesText } from '../services/share-text.ts';
import { newRecipeDraft } from '../services/recipe-draft.ts';
import { newRoutineDraft } from '../services/workout-draft.ts';
import { CaptureBar } from './CaptureBar.tsx';
import { CategoryBubble } from './CategoryBubble.tsx';
import type { CategoryId } from './categories.ts';
import { adjacentCategory, category as categoryOf, isCheckable } from './categories.ts';
import { HabitStrip } from './HabitStrip.tsx';
import { HomeHeader } from './HomeHeader.tsx';
import { Icon } from './Icon.tsx';
import { ItemList } from './ItemList.tsx';
import { NoticeBanner } from './NoticeBanner.tsx';
import { useListAction } from './use-list-action.ts';
import { useListMotion } from './use-list-motion.ts';
import { useDragPages } from './use-drag-pages.ts';
import type { OpenScreen } from './OpenScreenView.tsx';
import { screenFor } from './OpenScreenView.tsx';

/**
 * The list: habits on top, the category icons, one category's rows, and quick capture at
 * the foot (SPECS §2.2, The list). A tag picked from search replaces the category until it
 * is cleared.
 */

/** A neighbouring category's list, loaded so a drag can show it before it is current. */
interface Page {
  id: CategoryId;
  items: Item[];
  tags: ReadonlyMap<string, readonly string[]>;
}

interface Neighbours {
  previous: Page | null;
  next: Page | null;
}

const NO_NEIGHBOURS: Neighbours = { previous: null, next: null };

async function loadPage(context: AppContext, id: CategoryId | null): Promise<Page | null> {
  if (id === null) return null;
  const items = await listItems(context, { types: categoryOf(id).types });
  return { id, items, tags: await loadTagsFor(context, items) };
}

function noop(): void {}

interface HomeScreenProps {
  context: AppContext;
  categoryId: CategoryId;
  tag: string | null;
  /** Bumped by the app whenever data changed elsewhere, so this reloads. */
  version: number;
  notice: string | null;
  onDismissNotice: () => void;
  onCategoryChange: (id: CategoryId) => void;
  onClearTag: () => void;
  onOpenScreen: (screen: OpenScreen) => void;
  onSearch: () => void;
  onLibrary: () => void;
}

export function HomeScreen(props: HomeScreenProps) {
  const { context, categoryId, tag, version } = props;
  const shown = categoryOf(categoryId);
  const [items, setItems] = useState<Item[]>([]);
  const [habits, setHabits] = useState<ItemOfType<'habit'>[]>([]);
  const [states, setStates] = useState<ReadonlyMap<string, HabitState>>(new Map());
  const [rowTags, setRowTags] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const [knownTags, setKnownTags] = useState<{ tag: string; count: number }[]>([]);
  const [neighbours, setNeighbours] = useState<Neighbours>(NO_NEIGHBOURS);
  // Switching categories quickly starts loads that can finish out of order; only the
  // latest may fill the list.
  const latest = useRef(0);
  const motion = useListMotion();

  const refresh = useCallback(
    async function refreshList(): Promise<void> {
      latest.current += 1;
      const ticket = latest.current;
      const listed = await listItems(context, tag === null ? { types: shown.types } : { tag });
      const allHabits = await listItems(context, { types: ['habit'] });
      // A tag view has no neighbours: it is not one of the categories a drag moves between.
      const around: Neighbours =
        tag === null
          ? {
              previous: await loadPage(context, adjacentCategory(categoryId, -1)),
              next: await loadPage(context, adjacentCategory(categoryId, 1)),
            }
          : NO_NEIGHBOURS;
      const habitStates = await loadHabitStates(context, [
        ...allHabits,
        ...listed,
        ...(around.previous?.items ?? []),
        ...(around.next?.items ?? []),
      ]);
      const tagsOnRows = await loadTagsFor(context, listed);
      const tagCounts = await loadTagCounts(context);
      if (ticket !== latest.current) return;
      setItems(listed);
      setNeighbours(around);
      setHabits(allHabits.filter((item): item is ItemOfType<'habit'> => item.type === 'habit'));
      setStates(habitStates);
      setRowTags(tagsOnRows);
      setKnownTags(tagCounts);
      motion.settled();
    },
    [context, categoryId, shown, tag, version, motion],
  );

  const action = useListAction(refresh);

  // SPECS §2.2, The list: dragging sideways brings in the next or previous category. A tag
  // view is not one of them, and the habit cards scroll sideways themselves.
  const scroller = useRef<HTMLDivElement | null>(null);
  const track = useRef<HTMLDivElement | null>(null);
  useDragPages(
    scroller,
    track,
    tag === null,
    (by) => (by === 1 ? neighbours.next : neighbours.previous) !== null,
    function landOnNeighbour(by) {
      const page = by === 1 ? neighbours.next : neighbours.previous;
      if (page === null) return;
      // The neighbour already showed its rows; they stay while the reload confirms them,
      // and the page it came from becomes the neighbour on the other side.
      latest.current += 1;
      const left: Page = { id: categoryId, items, tags: rowTags };
      setItems(page.items);
      setRowTags(page.tags);
      setNeighbours(by === 1 ? { previous: left, next: null } : { previous: null, next: left });
      props.onCategoryChange(page.id);
    },
    '.habit-cards',
  );

  useEffect(
    function loadWheneverTheViewChanges() {
      void action.load();
    },
    [action.load],
  );

  /** True when captured or opened; false when the write failed, so the bar keeps the text. */
  async function onCapture(type: ItemType, text: string, tags: string[]): Promise<boolean> {
    // notes.md criterion 1: a note's first line is its title and the rest its body.
    const { title, body } = type === 'note' ? splitNote(text) : { title: text, body: null };
    if (type === 'routine') {
      // workout.md criterion 4: like a recipe, nothing is written until Save.
      const draft = newRoutineDraft(title);
      props.onOpenScreen({ module: 'workout', initial: { kind: 'routine-new', draft, tags } });
      return true;
    }
    if (type === 'recipe') {
      // cookbook.md criterion 1: a captured recipe opens straight into the editor, and
      // nothing is written until Save, so backing out of the add leaves no row.
      const draft = newRecipeDraft(title);
      props.onOpenScreen({ module: 'recipe', initial: { mode: 'new', draft, tags } });
      return true;
    }
    let captured: Item;
    try {
      captured = await captureItem(context, {
        type,
        title,
        tags,
        ...(body === null ? {} : { body }),
      });
    } catch (error) {
      action.report(error);
      return false;
    }
    // places.md criterion 1: a new place opens with Here one tap away. It is already
    // saved, so this only opens it; back closes it and keeps the place.
    if (captured.type === 'place') props.onOpenScreen({ module: 'place', place: captured });
    await motion.animate('add', () => action.load());
    return true;
  }

  /** SPECS §2.2, Look and motion: the list slides the way the finger went. */
  function changeCategory(next: CategoryId): void {
    // Picking the category already showing reloads nothing, so there is nothing to wait for.
    if (next === categoryId && tag === null) return;
    motion.changeCategory(categoryId, next, () => props.onCategoryChange(next));
  }

  /*
   * SPECS §2.2, Look and motion: no write waits on motion. Each write below starts the
   * moment it is asked for; only the redraw goes through the transition, which awaits the
   * write already under way and then reloads. A failed write is reported by action.run at
   * the redraw; the empty catch only keeps the gap before then quiet.
   */

  /** The tick lands first; the row folds away after it. */
  function onToggleDone(item: Item): void {
    const write = toggleDone(context, item);
    write.catch(() => undefined);
    motion.checkOff(item.done, () => action.run(write));
  }

  function onDelete(write: Promise<unknown>): void {
    write.catch(() => undefined);
    void motion.animate('delete', () => action.run(write));
  }

  function onOpen(item: Item): void {
    const screen = screenFor(item);
    if (screen !== null) props.onOpenScreen(screen);
  }

  /** A tag view's entries, all of them, sent off together: `#pc`, then everything under it. */
  async function shareTag(name: string): Promise<void> {
    try {
      await shareText(entriesText(items), `#${name}`);
    } catch (error) {
      action.report(error);
    }
  }

  const mixed = tag !== null || shown.types.length > 1;
  const foldDone = tag === null && shown.types.every(isCheckable);
  const openCount = items.filter((item) => !item.done).length;

  return (
    <div class="screen">
      <div class="screen__scroll" ref={scroller}>
        <HomeHeader onSearch={props.onSearch} onLibrary={props.onLibrary} />
        <NoticeBanner notice={props.notice} onDismiss={props.onDismissNotice} />
        <NoticeBanner notice={action.problem} onDismiss={action.dismiss} />
        <HabitStrip
          habits={habits}
          states={states}
          onToggleToday={(habit) => void action.run(toggleHabitToday(context, habit.id))}
          onShowAll={() => changeCategory('habit')}
        />
        <CategoryBubble selected={tag === null ? categoryId : null} onSelect={changeCategory} />
        <div class="pager">
          <div class="pager__track" ref={track}>
            <section class="section section--list">
              <div class="section__head">
                {tag === null ? (
                  <h2 class="section__title">{shown.label}</h2>
                ) : (
                  <button type="button" class="tag-chip tag-chip--on" onClick={props.onClearTag}>
                    {`#${tag}`}
                    <Icon name="close" size={14} label="Clear tag" />
                  </button>
                )}
                <span class="section__count">
                  {foldDone
                    ? `${openCount} open`
                    : `${items.length} item${items.length === 1 ? '' : 's'}`}
                </span>
                {tag === null || items.length === 0 ? null : (
                  <button
                    type="button"
                    class="section__link section__link--icon"
                    onClick={() => void shareTag(tag)}
                  >
                    <Icon name="share" size={16} />
                    Share all
                  </button>
                )}
              </div>
              <ItemList
                items={items}
                emptyMessage={tag === null ? 'Nothing here yet.' : `Nothing tagged #${tag}.`}
                habitStates={states}
                tagsByItem={rowTags}
                showType={mixed}
                foldDone={foldDone}
                onToggleDone={onToggleDone}
                onToggleToday={(habit) => void action.run(toggleHabitToday(context, habit.id))}
                onDelete={(item) => onDelete(deleteItem(context, item.id))}
                onDeleteDone={(rows) =>
                  onDelete(
                    deleteItems(
                      context,
                      rows.map((row) => row.id),
                    ),
                  )
                }
                onOpen={onOpen}
              />
            </section>
            {neighbours.previous === null ? null : (
              <PeekPage page={neighbours.previous} side="previous" states={states} />
            )}
            {neighbours.next === null ? null : (
              <PeekPage page={neighbours.next} side="next" states={states} />
            )}
          </div>
        </div>
      </div>
      <CaptureBar
        category={shown}
        knownTags={knownTags}
        disabled={false}
        onCapture={onCapture}
        onPickCategory={changeCategory}
      />
    </div>
  );
}

/**
 * A neighbouring category's list beside the current one, seen during a drag and not yet
 * touchable: `inert` keeps every control in it out of reach, of fingers and of TalkBack.
 */
function PeekPage({
  page,
  side,
  states,
}: {
  page: Page;
  side: 'previous' | 'next';
  states: ReadonlyMap<string, HabitState>;
}) {
  const shown = categoryOf(page.id);
  const foldDone = shown.types.every(isCheckable);
  const openCount = page.items.filter((item) => !item.done).length;
  return (
    <section class={`section section--peek section--peek-${side}`} inert aria-hidden="true">
      <div class="section__head">
        <h2 class="section__title">{shown.label}</h2>
        <span class="section__count">
          {foldDone
            ? `${openCount} open`
            : `${page.items.length} item${page.items.length === 1 ? '' : 's'}`}
        </span>
      </div>
      <ItemList
        items={page.items}
        emptyMessage="Nothing here yet."
        habitStates={states}
        tagsByItem={page.tags}
        showType={shown.types.length > 1}
        foldDone={foldDone}
        onToggleDone={noop}
        onToggleToday={noop}
        onDelete={noop}
        onOpen={noop}
      />
    </section>
  );
}
