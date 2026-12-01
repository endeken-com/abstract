const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

require.extensions['.ts'] = (module, path) => {
  const source = fs.readFileSync(path, 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  module._compile(js, path);
};
const { TranscriptFollow, transcriptAnchor } = require('../src/transcriptFollow.ts');
const { composerInputHeights } = require('../src/composerLayout.ts');

test('keyboard, composer and streamed output resize the list without ending follow', () => {
  const follow = new TranscriptFollow();
  follow.scroll(420, 500, 1000);
  follow.scroll(420, 230, 1200);
  assert.equal(follow.shouldFollow, true);
  follow.scroll(420, 550, 1400);
  assert.equal(follow.shouldFollow, true);
});

test('scrolling up preserves the reader position through later layout and output', () => {
  const follow = new TranscriptFollow();
  follow.beginGesture(300);
  assert.equal(follow.scroll(300, 400, 1200), false);
  assert.equal(follow.endGesture(300, 400, 1200), false);
  follow.scroll(300, 200, 1600);
  assert.equal(follow.shouldFollow, false);
  follow.jump();
  assert.equal(follow.shouldFollow, true);
});

test('dragging back to the end resumes follow; loading history suspends it', () => {
  const follow = new TranscriptFollow();
  follow.beginGesture(100);
  follow.endGesture(100, 400, 1200);
  follow.beginGesture(100);
  assert.equal(follow.endGesture(760, 400, 1200), true);
  assert.equal(follow.shouldFollow, true);
  follow.stopFollowing();
  assert.equal(follow.shouldFollow, false);
});

test('expanding a file change and scrolling slightly keeps live output from moving the reader', () => {
  const follow = new TranscriptFollow();
  follow.inspect();
  follow.scroll(600, 400, 1000);
  assert.equal(follow.shouldFollow, false);
  follow.beginGesture(600);
  assert.equal(follow.scroll(580, 400, 1000), false);
  assert.equal(follow.endGesture(580, 400, 1000), false);
  follow.scroll(580, 400, 1300);
  assert.equal(follow.shouldFollow, false);
  follow.beginGesture(580);
  assert.equal(follow.endGesture(850, 400, 1300), false);
  follow.beginGesture(850);
  assert.equal(follow.endGesture(900, 400, 1300), true);
});

test('a small upward drag or fling from the end stops following, however short', () => {
  for (const distance of [2, 20, 60, 200]) {
    const dragged = new TranscriptFollow();
    dragged.beginGesture(600);
    assert.equal(dragged.scroll(600 - distance, 400, 1000), false, `drag of ${distance}`);
    assert.equal(dragged.endGesture(600 - distance, 400, 1000), false, `drag of ${distance}`);
    dragged.scroll(600 - distance, 400, 1300);
    assert.equal(dragged.shouldFollow, false, `drag of ${distance}`);

    // A fling: the drag ends, then momentum carries on from where the finger let go.
    const flung = new TranscriptFollow();
    flung.beginGesture(600);
    flung.endGesture(600 - distance / 2, 400, 1000);
    flung.beginMomentum();
    flung.scroll(600 - distance, 400, 1000);
    assert.equal(flung.endGesture(600 - distance, 400, 1000), false, `fling of ${distance}`);
  }
});

// Seen on iOS: a quick flick ends its drag before the list has moved, and no momentum start follows.
test('a flick that lets go before the list moves stops following where it will settle', () => {
  const follow = new TranscriptFollow();
  follow.beginGesture(600);
  assert.equal(follow.endGesture(600, 400, 1000, 540), false);
  let reached = 0;
  follow.followUp(() => { reached += 1; }, { frame: () => () => {}, after: () => () => {} });
  assert.equal(reached, 0);
  // Flung back down to the end, it follows again.
  follow.beginGesture(540);
  assert.equal(follow.endGesture(560, 400, 1000, 600), true);
});

test('the tolerance at the end only applies on the way back down', () => {
  const follow = new TranscriptFollow();
  follow.beginGesture(600);
  follow.endGesture(400, 400, 1000);
  follow.beginGesture(400);
  assert.equal(follow.endGesture(540, 400, 1000), true);
});

test('starting a drag or a fling cancels follow-ups still waiting to scroll to the end', () => {
  const pending = new Map();
  let next = 0;
  const queue = (run) => { const id = next++; pending.set(id, run); return () => pending.delete(id); };
  const clock = { frame: queue, after: (_ms, run) => queue(run) };
  const flush = () => { const runs = [...pending.values()]; pending.clear(); runs.forEach(run => run()); };
  for (const start of ['drag', 'momentum']) {
    const follow = new TranscriptFollow();
    let reached = 0;
    follow.followUp(() => { reached += 1; }, clock);
    assert.equal(reached, 1);
    assert.equal(pending.size, 3);
    if (start === 'drag') follow.beginGesture(600); else follow.beginMomentum();
    assert.equal(pending.size, 0, start);
    flush();
    assert.equal(reached, 1, start);
  }
});

test('follow-ups stop once the reader leaves the end, and never start while not following', () => {
  const pending = [];
  const clock = { frame: run => { pending.push(run); return () => {}; }, after: (_ms, run) => { pending.push(run); return () => {}; } };
  const follow = new TranscriptFollow();
  let reached = 0;
  follow.followUp(() => { reached += 1; }, clock);
  follow.stopFollowing();
  pending.forEach(run => run());
  assert.equal(reached, 1);
  follow.followUp(() => { reached += 1; }, clock);
  assert.equal(reached, 1);
});

// React Native 0.83 on iOS records the row it anchors to only while the anchor is on. Turning it on
// shifts the list by however far that row has moved since it was last on: thousands of points (ABS-225).
test('native anchoring is never switched, so it cannot change mid-gesture', () => {
  assert.deepEqual(transcriptAnchor, { minIndexForVisible: 1 });
  assert.ok(Object.isFrozen(transcriptAnchor));
  const source = fs.readFileSync(require.resolve('../src/ChatWorkspace.tsx'), 'utf8');
  assert.match(source, /maintainVisibleContentPosition=\{transcriptAnchor\}/);
  assert.doesNotMatch(source, /setAnchored|anchored \?/);
});

test('the composer starts at three lines and scrolls within the space a phone has', () => {
  assert.deepEqual(composerInputHeights(844, 0, 47, 1), { minHeight: 78, maxHeight: 180 });
  assert.deepEqual(composerInputHeights(667, 340, 47, 1), { minHeight: 78, maxHeight: 90 });
  assert.deepEqual(composerInputHeights(667, 340, 47, 1.8), { minHeight: 90, maxHeight: 90 });
  assert.deepEqual(composerInputHeights(500, 300, 40, 2), { minHeight: 56, maxHeight: 56 });
});
