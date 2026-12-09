/**
 * Whether a finished touch was a page-turning swipe (`docs/modules/reading-queue.md`
 * criterion 11a).
 *
 * Pure, so the thresholds and the zoomed-page rule are tests rather than feel.
 */

export interface Gesture {
  /** Horizontal travel in CSS pixels; negative is right-to-left. */
  dx: number;
  dy: number;
  durationMs: number;
  /** Whether, when the touch began, the page could still scroll in each direction. */
  couldScrollLeft: boolean;
  couldScrollRight: boolean;
}

/** Far enough that a tap or a wobble never turns a page. */
const MIN_DISTANCE = 60;

/** Mostly sideways: scrolling down a page must never turn it. */
const HORIZONTAL_DOMINANCE = 2;

/** A swipe is quick. A slow sideways drag is someone panning a zoomed page. */
const MAX_DURATION_MS = 700;

export function swipeTurn(gesture: Gesture): 'next' | 'previous' | null {
  const { dx, dy, durationMs } = gesture;
  if (Math.abs(dx) < MIN_DISTANCE) return null;
  if (Math.abs(dx) < Math.abs(dy) * HORIZONTAL_DOMINANCE) return null;
  if (durationMs > MAX_DURATION_MS) return null;

  // Finger right-to-left: the content moves left, revealing what is to the right — the
  // rest of a zoomed page if there is any, the next page if not.
  if (dx < 0) return gesture.couldScrollRight ? null : 'next';
  return gesture.couldScrollLeft ? null : 'previous';
}

/**
 * Where a list dragged sideways settles when the finger lifts (SPECS §2.2, The list). The
 * neighbouring list has been in view the whole drag; this decides whether it takes over.
 */
export interface PageRelease {
  /** How far the finger travelled sideways, in CSS pixels; negative is right-to-left. */
  dx: number;
  /** The page's width. */
  width: number;
  /** Sideways speed over the last moments of the drag, in pixels per millisecond. */
  velocity: number;
  /** Whether there is a page to land on in each direction. */
  hasNext: boolean;
  hasPrevious: boolean;
}

/** Past a third of the width, the next page has the screen more than this one does. */
const SETTLE_FRACTION = 1 / 3;

/** A flick: fast enough to mean "next" however short it was. */
const FLICK_VELOCITY = 0.5;

/** But not so short that a twitch during a tap counts as a flick. */
const FLICK_MIN_DISTANCE = 32;

export function pageRelease(release: PageRelease): 'next' | 'previous' | null {
  const { dx, width, velocity } = release;
  const far = Math.abs(dx) > width * SETTLE_FRACTION;
  // A flick counts only in the direction the page was already moving.
  const flicked =
    Math.abs(dx) >= FLICK_MIN_DISTANCE &&
    Math.abs(velocity) >= FLICK_VELOCITY &&
    Math.sign(velocity) === Math.sign(dx);
  if (!far && !flicked) return null;
  if (dx < 0) return release.hasNext ? 'next' : null;
  return release.hasPrevious ? 'previous' : null;
}

/**
 * How far the page moves for a finger that has travelled `dx`. With nothing to reveal it
 * still gives a little, so the edge reads as an edge and not as a frozen screen.
 */
export function dragOffset(dx: number, hasPage: boolean): number {
  return hasPage ? dx : dx / 4;
}
