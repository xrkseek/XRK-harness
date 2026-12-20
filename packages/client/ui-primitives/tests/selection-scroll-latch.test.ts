/**
 * Selection edge-scroll latch — ContextMenu must not dismiss on that scroll.
 */
import { describe, expect, it } from "vitest";
import {
  isSelectionScrollGestureActive,
  setSelectionScrollGestureActive,
} from "../src/selection-scroll-latch.ts";

describe("selection-scroll-latch", () => {
  it("defaults off and toggles", () => {
    setSelectionScrollGestureActive(false);
    expect(isSelectionScrollGestureActive()).toBe(false);
    setSelectionScrollGestureActive(true);
    expect(isSelectionScrollGestureActive()).toBe(true);
    setSelectionScrollGestureActive(false);
    expect(isSelectionScrollGestureActive()).toBe(false);
  });
});
