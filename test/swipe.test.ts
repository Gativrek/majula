import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Gesture, PageRelease } from '../src/ui/swipe.ts';
import { dragOffset, pageRelease, swipeTurn } from '../src/ui/swipe.ts';

/** A quick, clean swipe on a page that fits the width, unless told otherwise. */
function gesture(overrides: Partial<Gesture>): Gesture {
  return {
    dx: 0,
    dy: 0,
    durationMs: 200,
    couldScrollLeft: false,
    couldScrollRight: false,
    ...overrides,
  };
}

describe('swiping between pages (reading-queue.md 11a)', function swipeSuite() {
  it('turns forward on a swipe left and back on a swipe right', function directions() {
    assert.equal(swipeTurn(gesture({ dx: -120 })), 'next');
    assert.equal(swipeTurn(gesture({ dx: 120 })), 'previous');
  });

  it('ignores a tap or a short wobble', function short() {
    assert.equal(swipeTurn(gesture({ dx: -20 })), null);
    assert.equal(swipeTurn(gesture({ dx: 59 })), null);
  });

  it('never turns while scrolling down a page', function vertical() {
    assert.equal(swipeTurn(gesture({ dx: -90, dy: 300 })), null);
    assert.equal(swipeTurn(gesture({ dx: -90, dy: 60 })), null, 'not sideways enough');
    assert.equal(swipeTurn(gesture({ dx: -130, dy: 60 })), 'next', 'sideways enough');
  });

  it('ignores a slow drag, which is panning', function slow() {
    assert.equal(swipeTurn(gesture({ dx: -200, durationMs: 1200 })), null);
  });

  it('pans a zoomed page instead of turning while it can still scroll', function zoomed() {
    assert.equal(swipeTurn(gesture({ dx: -150, couldScrollRight: true })), null);
    assert.equal(swipeTurn(gesture({ dx: 150, couldScrollLeft: true })), null);
  });

  it('turns from a zoomed page once it is already at that edge', function atEdge() {
    // At the right edge, still able to scroll left: a swipe left turns forward.
    assert.equal(swipeTurn(gesture({ dx: -150, couldScrollLeft: true })), 'next');
    assert.equal(swipeTurn(gesture({ dx: 150, couldScrollRight: true })), 'previous');
  });
});

/** A slow release on a 360px list with a category on both sides, unless told otherwise. */
function release(overrides: Partial<PageRelease>): PageRelease {
  return { dx: 0, width: 360, velocity: 0, hasNext: true, hasPrevious: true, ...overrides };
}

describe('letting go of a dragged list (SPECS §2.2, The list)', function releaseSuite() {
  it('lands on the neighbour once it has more than a third of the width', function far() {
    assert.equal(pageRelease(release({ dx: -130 })), 'next');
    assert.equal(pageRelease(release({ dx: 130 })), 'previous');
  });

  it('springs back from a peek', function peek() {
    assert.equal(pageRelease(release({ dx: -100 })), null);
    assert.equal(pageRelease(release({ dx: 90 })), null);
  });

  it('lands on a short flick in the direction of the drag', function flick() {
    assert.equal(pageRelease(release({ dx: -50, velocity: -0.8 })), 'next');
    assert.equal(pageRelease(release({ dx: 50, velocity: 0.8 })), 'previous');
  });

  it('springs back when the finger reversed before letting go', function reversed() {
    assert.equal(pageRelease(release({ dx: -100, velocity: 0.8 })), null);
  });

  it('never takes a twitch for a flick', function twitch() {
    assert.equal(pageRelease(release({ dx: -20, velocity: -1.5 })), null);
  });

  it('stays put at either end of the row', function ends() {
    assert.equal(pageRelease(release({ dx: -300, hasNext: false })), null);
    assert.equal(pageRelease(release({ dx: 300, hasPrevious: false })), null);
  });

  it('follows the finger, and gives only a little at an end', function offset() {
    assert.equal(dragOffset(-80, true), -80);
    assert.equal(dragOffset(-80, false), -20);
  });
});
