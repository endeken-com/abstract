// The transcript list's native anchoring, kept on for good (ABS-225). On iOS, React Native 0.83 records
// the row it anchors to only while anchoring is on; switching it on adjusts the list by however far that
// row moved since it was last on, which jumped the transcript by thousands of points mid-drag. Kept on,
// the anchor is always the first visible row, so output below it and rows opening at or below it never
// move the reader, and rows mounting above it keep the reader in place.
export const transcriptAnchor = Object.freeze({ minIndexForVisible: 1 });

export type FollowClock = { frame(run: () => void): () => void; after(ms: number, run: () => void): () => void };

// Only a reader's gesture changes whether the transcript follows new output.
// Layout changes and programmatic scrolling must not turn following off.
export class TranscriptFollow {
  private following = true;
  private gesture = false;
  private gestureStart = 0;
  private inspecting = false;
  private pending: Array<() => void> = [];

  get shouldFollow() { return this.following && !this.gesture; }
  get isGestureActive() { return this.gesture; }

  beginGesture(offset: number) { this.cancelFollowUps(); this.gesture = true; this.gestureStart = offset; }
  // A fling carries on its drag: it keeps the drag's start, so moving up across both still leaves the end.
  beginMomentum() { this.cancelFollowUps(); this.gesture = true; }

  // Any move up from where the gesture started stops following; the tolerance at the end only lets a
  // reader coming back down resume it.
  scroll(offset: number, viewport: number, content: number) {
    if (this.gesture) {
      const endTolerance = this.inspecting ? 8 : 80;
      this.following = offset >= this.gestureStart - 1 && offset + viewport >= content - endTolerance;
    }
    return this.following;
  }

  // A drag's end also knows where its fling will settle. A quick flick can let go before the list moves,
  // and iOS doesn't always report the fling's start, so going up by either measure leaves the end.
  endGesture(offset: number, viewport: number, content: number, settlesAt = offset) {
    this.scroll(Math.min(offset, settlesAt), viewport, content);
    this.gesture = false;
    if (this.following) this.inspecting = false;
    return this.following;
  }

  // Scrolls to the end now, and again after the next frame, 100 ms and 300 ms, as rows measure.
  followUp(reachEnd: () => void, clock: FollowClock) {
    this.cancelFollowUps();
    if (!this.shouldFollow) return;
    const run = () => { if (this.shouldFollow) reachEnd(); };
    run();
    this.pending = [clock.frame(run), clock.after(100, run), clock.after(300, run)];
  }

  cancelFollowUps() { this.pending.forEach(cancel => cancel()); this.pending = []; }

  stopFollowing() { this.following = false; this.gesture = false; this.inspecting = false; }
  inspect() { this.following = false; this.gesture = false; this.inspecting = true; }
  jump() { this.following = true; this.gesture = false; this.inspecting = false; }
}
