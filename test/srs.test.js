const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/srs.js');
const F = require('../src/format.js');
const T0 = new Date(2026, 10, 26, 12, 0, 0).getTime();

test('new card learning steps then graduates', () => {
  let s = S.newSrs();
  s = S.schedule(s, 3, T0); assert.equal(s.state, 'learning'); assert.equal(s.due - T0, 10 * S.MIN);
  s = S.schedule(s, 3, s.due); assert.equal(s.state, 'review'); assert.equal(s.interval, 1);
});

test('again keeps card in same session', () => {
  const s = S.schedule(S.newSrs(), 1, T0);
  assert.equal(s.due - T0, S.MIN);
});

test('easy gives longer interval than good', () => {
  const g = S.schedule(S.newSrs(), 4, T0);
  assert.equal(g.interval, 4);
  let r = { state: 'review', interval: 10, ease: 2.5, due: T0, reps: 5, lapses: 0, step: 0 };
  const good = S.schedule(r, 3, T0), easy = S.schedule(r, 4, T0), hard = S.schedule(r, 2, T0);
  assert.ok(hard.interval < good.interval && good.interval < easy.interval, [hard.interval, good.interval, easy.interval].join());
});

test('lapse: relearning, shorter interval, lower ease', () => {
  let r = { state: 'review', interval: 20, ease: 2.5, due: T0, reps: 5, lapses: 0, step: 0 };
  const a = S.schedule(r, 1, T0);
  assert.equal(a.state, 'relearning'); assert.equal(a.lapses, 1); assert.equal(a.interval, 10); assert.ok(a.ease < 2.5);
  const back = S.schedule(a, 3, a.due);
  assert.equal(back.state, 'review'); assert.equal(back.interval, 10);
});

test('queue respects daily new limit and counts reviews', () => {
  const deck = { id: 'd', newPerDay: 2, reviewsPerDay: 1 };
  const cards = [1, 2, 3, 4].map(i => ({ id: 'c' + i, deckId: 'd', createdAt: i, srs: S.newSrs() }));
  cards.push({ id: 'r1', deckId: 'd', srs: { state: 'review', due: T0 - 1, interval: 3, ease: 2.5 } });
  cards.push({ id: 'r2', deckId: 'd', srs: { state: 'review', due: T0 - 1, interval: 3, ease: 2.5 } });
  const data = { decks: [deck], cards, reviews: [{ c: 'c1', d: 0, g: 3, t: T0 - 1000, k: 'd', n: 1 }] };
  const q = S.buildQueue(data, new Set(['d']), T0);
  assert.equal(q.new.length, 1);
  assert.equal(q.review.length, 1);
});

test('reverse cards produce two units', () => {
  assert.equal(S.units([{ id: 'a', reverse: true, srs: S.newSrs() }]).length, 2);
});

test('formatting escapes html and renders blocks', () => {
  const h = F.render('<script>x</script> **b**\n```\na < b\n```\n| x | y |\n|---|---|\n| 1 | 2 |');
  assert.ok(!h.includes('<script>'));
  assert.match(h, /<strong>b<\/strong>/);
  assert.match(h, /<pre><code>a &lt; b<\/code><\/pre>/);
  assert.match(h, /<th>x<\/th>/);
});
