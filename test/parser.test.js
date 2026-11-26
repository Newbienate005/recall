const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/parser.js');

test('pipe format, keeps pipes in answers', () => {
  const r = P.parse('What filters output? | show run | include hostname\nDNS port | 53\nbroken line without sep');
  assert.equal(r.format, 'pipe');
  assert.equal(r.cards[0].front, 'What filters output?');
  assert.equal(r.cards[0].back, 'show run | include hostname');
  assert.equal(r.cards[1].back, '53');
  assert.ok(r.cards[2].error);
});

test('pipe tags and escaped pipe', () => {
  const r = P.parse('a \\| b? | yes || exam1 weak');
  assert.equal(r.cards[0].front, 'a | b?');
  assert.deepEqual(r.cards[0].tags, ['exam1', 'weak']);
});

test('tab format with header', () => {
  const r = P.parse('Question\tAnswer\nOSPF AD\t110\nRIP AD\t120\tinterior');
  assert.equal(r.format, 'tab');
  assert.equal(r.cards.length, 2);
  assert.deepEqual(r.cards[1].tags, ['interior']);
});

test('Q/A blocks with NotebookLM decoration and multiline answers', () => {
  const t = '**Q:** What is VLSM?\n**A:** Variable length subnet masking.\nLets you use different masks.\n\n1. Q: Config?\nA:\n```\ninterface g0/1\n\n no shut\n```\n\nQ: orphan question';
  const r = P.parse(t);
  assert.equal(r.format, 'qa');
  assert.equal(r.cards[0].front, 'What is VLSM?');
  assert.match(r.cards[0].back, /different masks/);
  assert.match(r.cards[1].back, /no shut/);
  assert.ok(r.cards[2].error);
});

test('Front/Back blocks', () => {
  const r = P.parse('Front: ARP?\nBack: Maps IP to MAC\nTags: l2\n\nFront: NAT?\nBack: Translates addresses');
  assert.equal(r.format, 'frontback');
  assert.equal(r.cards.length, 2);
  assert.deepEqual(r.cards[0].tags, ['l2']);
});

test('CSV with quotes and newlines', () => {
  const r = P.parse('front,back\n"Port, HTTPS",443\n"Multi","line\nanswer"\nnocomma');
  assert.equal(r.format, 'csv');
  assert.equal(r.cards[0].front, 'Port, HTTPS');
  assert.equal(r.cards[1].back, 'line\nanswer');
  assert.ok(r.cards[2].error);
});

test('markdown table', () => {
  const r = P.parse('| Question | Answer |\n|---|---|\n| SSH port | 22 |\n| Telnet | 23 |');
  assert.equal(r.format, 'markdown');
  assert.equal(r.cards.length, 2);
  assert.equal(r.cards[1].back, '23');
});

test('duplicates', () => {
  const rows = P.parse('A | 1\nB | 2\nB | 2\nC | 9').cards;
  P.markDuplicates(rows, [{ front: 'a', back: '1.' }, { front: 'C', back: '3' }]);
  assert.deepEqual(rows.map(r => r.dup), ['exact', null, 'paste', 'front']);
});

test('CSV roundtrip', () => {
  const cards = [{ front: 'a,b', back: 'say "hi"\nok', tags: ['x'] }];
  const back = P.parse(P.toCSV(cards, true), 'csv').cards;
  assert.equal(back[0].front, 'a,b');
  assert.equal(back[0].back, 'say "hi"\nok');
  assert.deepEqual(back[0].tags, ['x']);
});
