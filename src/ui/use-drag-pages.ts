import type { RefObject } from 'react';
import { useEffect, useRef } from 'react';
import { motionAllowed } from './motion.ts';
import { dragOffset, pageRelease } from './swipe.ts';

/**
 * The list follows a sideways drag (SPECS §2.2, The list): the neighbouring category's
 * list comes into view beside it as the finger moves, the way the next short video does,
 * and takes over only once the finger lifts far enough along or with a flick. Short of
 * that the list springs back. The neighbour shows but cannot be touched until it lands.
 *
 * The drag moves `track` directly, frame by frame, rather than through a render: a
 * render per touchmove would lag behind the finger.
 *
 * A touch decides early whether it is a drag at all. Mostly sideways, and it is, and from
 * then on it is not a scroll either. Mostly down, and the page scrolls as it always has
 * and nothing here moves.
 *
 * @param surface where a drag may start: the whole scrolling screen.
 * @param track what moves: the current list, with its neighbours laid out either side.
 * @param canTurn whether there is a page in that direction; read through a ref.
 * @param onTurn called once the neighbour has slid fully into place, to make it current;
 *   the track's offset is cleared on the next frame, after that render.
 * @param ignore a selector for parts that scroll sideways themselves.
 */
export function useDragPages(
  surface: RefObject<HTMLElement | null>,
  track: RefObject<HTMLElement | null>,
  enabled: boolean,
  canTurn: (by: 1 | -1) => boolean,
  onTurn: (by: 1 | -1) => void,
  ignore?: string,
): void {
  const latest = useRef({ canTurn, onTurn });
  latest.current = { canTurn, onTurn };

  useEffect(
    function followSidewaysDrags() {
      const area = surface.current;
      if (!enabled || area === null) return undefined;
      const scroller: HTMLElement = area;

      /** Past this many pixels a touch has a direction. Less is a tap or a tremor. */
      const DECIDE_AFTER = 10;
      /** Sideways must beat down by this much to be a drag rather than a scroll. */
      const SIDEWAYS_BIAS = 1.2;
      /** Only the last moments of a drag say how fast the finger was going. */
      const VELOCITY_WINDOW_MS = 100;
      const SETTLE_MS = 220;

      let start: { x: number; y: number } | null = null;
      let mode: 'undecided' | 'drag' | 'scroll' = 'undecided';
      let samples: { x: number; at: number }[] = [];
      let settling = false;

      function moveTo(offset: number, animate: boolean): void {
        const moving = track.current;
        if (moving === null) return;
        moving.style.transition =
          animate && motionAllowed()
            ? `transform ${SETTLE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`
            : '';
        moving.style.transform = offset === 0 ? '' : `translateX(${offset}px)`;
      }

      /** Runs `then` once the track has finished sliding, or at once with no animation. */
      function afterSettle(then: () => void): void {
        const moving = track.current;
        if (moving === null || !motionAllowed()) {
          then();
          return;
        }
        let done = false;
        function finish(): void {
          if (done) return;
          done = true;
          moving?.removeEventListener('transitionend', finish);
          then();
        }
        moving.addEventListener('transitionend', finish);
        // transitionend never fires if nothing moved or the page was hidden meanwhile.
        setTimeout(finish, SETTLE_MS + 80);
      }

      function onTouchStart(event: TouchEvent): void {
        const touch = event.touches[0];
        start = null;
        mode = 'undecided';
        samples = [];
        if (settling || event.touches.length !== 1 || touch === undefined) return;
        if (
          ignore !== undefined &&
          event.target instanceof Element &&
          event.target.closest(ignore) !== null
        ) {
          return;
        }
        start = { x: touch.clientX, y: touch.clientY };
      }

      function onTouchMove(event: TouchEvent): void {
        const touch = event.touches[0];
        if (start === null || touch === undefined || mode === 'scroll') return;
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        if (mode === 'undecided') {
          if (Math.hypot(dx, dy) < DECIDE_AFTER) return;
          mode = Math.abs(dx) > Math.abs(dy) * SIDEWAYS_BIAS ? 'drag' : 'scroll';
          if (mode === 'scroll') return;
        }
        if (event.cancelable) event.preventDefault();
        samples.push({ x: touch.clientX, at: event.timeStamp });
        while (samples.length > 2 && event.timeStamp - (samples[0]?.at ?? 0) > VELOCITY_WINDOW_MS) {
          samples.shift();
        }
        moveTo(dragOffset(dx, latest.current.canTurn(dx < 0 ? 1 : -1)), false);
      }

      function onTouchEnd(event: TouchEvent): void {
        const touch = event.changedTouches[0];
        const began = start;
        start = null;
        if (mode !== 'drag' || began === null || touch === undefined) return;
        const moving = track.current;
        if (moving === null) return;
        const dx = touch.clientX - began.x;
        const first = samples[0];
        const last = samples[samples.length - 1];
        const velocity =
          first !== undefined && last !== undefined && last.at > first.at
            ? (last.x - first.x) / (last.at - first.at)
            : 0;
        const turn = pageRelease({
          dx,
          width: moving.offsetWidth,
          velocity,
          hasNext: latest.current.canTurn(1),
          hasPrevious: latest.current.canTurn(-1),
        });
        if (turn === null) {
          moveTo(0, true);
          return;
        }
        const by = turn === 'next' ? 1 : -1;
        settling = true;
        moveTo(-by * moving.offsetWidth, true);
        afterSettle(function landOnNeighbour() {
          latest.current.onTurn(by);
          // The render that makes the neighbour current lands before the next frame; only
          // then can the track go back to the middle without the old list flashing there.
          requestAnimationFrame(function recentre() {
            moveTo(0, false);
            settling = false;
          });
        });
      }

      function onTouchCancel(): void {
        if (mode === 'drag') moveTo(0, true);
        start = null;
        mode = 'undecided';
      }

      scroller.addEventListener('touchstart', onTouchStart, { passive: true });
      // Not passive: once a touch is a drag, it must stop being a scroll.
      scroller.addEventListener('touchmove', onTouchMove, { passive: false });
      scroller.addEventListener('touchend', onTouchEnd, { passive: true });
      scroller.addEventListener('touchcancel', onTouchCancel, { passive: true });
      return function stopFollowing() {
        scroller.removeEventListener('touchstart', onTouchStart);
        scroller.removeEventListener('touchmove', onTouchMove);
        scroller.removeEventListener('touchend', onTouchEnd);
        scroller.removeEventListener('touchcancel', onTouchCancel);
        moveTo(0, false);
      };
    },
    [surface, track, enabled, ignore],
  );
}
