/* SM-2 style scheduler (Anki-like learning steps). Shared by renderer (window.SRS) and main process (require). */
(function (root) {
  'use strict';

  const MIN = 60 * 1000, DAY = 24 * 60 * MIN;
  const ROLLOVER_HOUR = 4;                 // a "day" starts at 4am, so late-night cramming counts for the evening before
  const LEARN_STEPS = [1, 10];             // minutes, for new cards
  const RELEARN_STEPS = [10];              // minutes, after forgetting a review card
  const GRADUATE_DAYS = 1, EASY_DAYS = 4;
  const START_EASE = 2.5, MIN_EASE = 1.3;
  const LAPSE_FACTOR = 0.5;                // interval multiplier after a lapse
  const LEARN_AHEAD = 20 * MIN;            // learning cards due within this window can be shown early when nothing else is left

  function startOfDay(ts) {
    const d = new Date(ts - ROLLOVER_HOUR * 3600 * 1000);
    d.setHours(0, 0, 0, 0);
    return d.getTime() + ROLLOVER_HOUR * 3600 * 1000;
  }
  function dayKey(ts) {
    const d = new Date(ts - ROLLOVER_HOUR * 3600 * 1000);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function addDays(ts, n) { const d = new Date(startOfDay(ts)); d.setDate(d.getDate() + n); return d.getTime(); }
  function endOfToday(now) { return addDays(now, 1) - 1; }

  function newSrs() { return { state: 'new', due: 0, interval: 0, ease: START_EASE, reps: 0, lapses: 0, step: 0 }; }

  /** grade: 1 Again, 2 Hard, 3 Good, 4 Easy. Returns a NEW srs object. */
  function schedule(srs, grade, now) {
    const s = Object.assign(newSrs(), srs || {});
    now = now || Date.now();
    s.reps += 1;

    if (s.state === 'new' || s.state === 'learning') {
      s.state = 'learning';
      if (grade === 1) { s.step = 0; s.due = now + LEARN_STEPS[0] * MIN; }
      else if (grade === 2) {
        const a = LEARN_STEPS[s.step], b = LEARN_STEPS[s.step + 1] || a * 1.5;
        s.due = now + Math.round((a + b) / 2) * MIN;
      }
      else if (grade === 3) {
        s.step += 1;
        if (s.step >= LEARN_STEPS.length) return graduate(s, GRADUATE_DAYS, now);
        s.due = now + LEARN_STEPS[s.step] * MIN;
      }
      else return graduate(s, EASY_DAYS, now);
      return s;
    }

    if (s.state === 'relearning') {
      if (grade === 1) { s.step = 0; s.due = now + RELEARN_STEPS[0] * MIN; return s; }
      if (grade === 2) { s.due = now + RELEARN_STEPS[s.step] * 1.5 * MIN; return s; }
      if (grade === 3) {
        s.step += 1;
        if (s.step >= RELEARN_STEPS.length) return graduate(s, Math.max(1, s.interval), now);
        s.due = now + RELEARN_STEPS[s.step] * MIN; return s;
      }
      return graduate(s, Math.max(1, s.interval) + 1, now);
    }

    // review
    const ivl = Math.max(1, s.interval);
    const overdue = Math.max(0, Math.floor((startOfDay(now) - startOfDay(s.due)) / DAY));
    let next;
    if (grade === 1) {
      s.lapses += 1;
      s.ease = Math.max(MIN_EASE, s.ease - 0.2);
      s.interval = Math.max(1, Math.round(ivl * LAPSE_FACTOR));
      s.state = 'relearning'; s.step = 0; s.due = now + RELEARN_STEPS[0] * MIN;
      return s;
    }
    if (grade === 2) { s.ease = Math.max(MIN_EASE, s.ease - 0.15); next = Math.max(ivl + 1, Math.round(ivl * 1.2)); }
    else if (grade === 3) { next = Math.max(ivl + 1, Math.round((ivl + overdue / 2) * s.ease)); }
    else { s.ease += 0.15; next = Math.max(ivl + 2, Math.round((ivl + overdue) * s.ease * 1.3)); }
    s.interval = Math.min(next, 36500);
    s.due = addDays(now, s.interval);
    return s;
  }

  function graduate(s, days, now) {
    s.state = 'review'; s.step = 0; s.interval = Math.round(days); s.due = addDays(now, s.interval);
    return s;
  }

  /** Human label for the interval a grade would produce, e.g. "10m", "3d". */
  function previewInterval(srs, grade, now) {
    now = now || Date.now();
    const s = schedule(srs, grade, now);
    const ms = s.due - now;
    if (s.state === 'review') return fmtDays(s.interval);
    return ms < 60 * MIN ? Math.max(1, Math.round(ms / MIN)) + 'm' : Math.round(ms / (60 * MIN)) + 'h';
  }
  function fmtDays(d) {
    if (d < 30) return d + 'd';
    if (d < 365) return (d / 30).toFixed(d < 60 ? 1 : 0).replace(/\.0$/, '') + 'mo';
    return (d / 365).toFixed(1).replace(/\.0$/, '') + 'y';
  }

  /* ---------- Deck tree helpers ---------- */
  function subtreeIds(decks, deckId) {
    const ids = new Set([deckId]);
    let grew = true;
    while (grew) { grew = false; decks.forEach(d => { if (d.parentId && ids.has(d.parentId) && !ids.has(d.id)) { ids.add(d.id); grew = true; } }); }
    return ids;
  }

  /** Units = (card, direction) pairs. Direction 0 = front→back, 1 = back→front (reverse cards). */
  function units(cards) {
    const out = [];
    cards.forEach(c => {
      out.push({ card: c, dir: 0, srs: c.srs || newSrs() });
      if (c.reverse) out.push({ card: c, dir: 1, srs: c.srsR || newSrs() });
    });
    return out;
  }

  function todayCounts(data, now) {
    const key = dayKey(now), start = startOfDay(now);
    const per = {};
    const log = data.reviews || [];
    for (let i = log.length - 1; i >= 0; i--) {
      const r = log[i];
      if (r.t < start) break;
      if (r.cram || dayKey(r.t) !== key) continue;
      const p = per[r.k] || (per[r.k] = { newSeen: new Set(), revSeen: new Set() });
      const u = r.c + ':' + r.d;
      if (r.n) p.newSeen.add(u); else if (r.rv) p.revSeen.add(u);
    }
    const res = {};
    Object.keys(per).forEach(k => { res[k] = { new: per[k].newSeen.size, rev: per[k].revSeen.size }; });
    return res;
  }

  /**
   * Build today's study queue for a set of decks (each deck applies its own daily limits).
   * Returns { learning:[], review:[], new:[] } of units, plus counts.
   */
  function buildQueue(data, deckIds, now) {
    now = now || Date.now();
    const eod = endOfToday(now);
    const done = todayCounts(data, now);
    const res = { learning: [], review: [], new: [], laterLearning: [] };
    const decks = data.decks.filter(d => deckIds.has(d.id));
    decks.forEach(deck => {
      const cards = data.cards.filter(c => c.deckId === deck.id);
      const us = units(cards);
      const d = done[deck.id] || { new: 0, rev: 0 };
      let newLeft = Math.max(0, (deck.newPerDay != null ? deck.newPerDay : 20) - d.new);
      let revLeft = Math.max(0, (deck.reviewsPerDay != null ? deck.reviewsPerDay : 200) - d.rev);
      const learning = [], review = [], fresh = [];
      us.forEach(u => {
        const st = u.srs.state;
        if (st === 'new') fresh.push(u);
        else if (st === 'learning' || st === 'relearning') {
          if (u.srs.due <= now) learning.push(u);
          else if (u.srs.due <= eod) res.laterLearning.push(u);
        } else if (u.srs.due <= eod) review.push(u);
      });
      review.sort((a, b) => a.srs.due - b.srs.due);
      fresh.sort((a, b) => (a.card.createdAt - b.card.createdAt) || (a.card.order || 0) - (b.card.order || 0) || a.dir - b.dir);
      res.learning.push(...learning);
      res.review.push(...review.slice(0, revLeft));
      res.new.push(...fresh.slice(0, newLeft));
    });
    res.learning.sort((a, b) => a.srs.due - b.srs.due);
    res.laterLearning.sort((a, b) => a.srs.due - b.srs.due);
    return res;
  }

  function dueSummary(data, deckId, now) {
    const ids = deckId ? subtreeIds(data.decks, deckId) : new Set(data.decks.map(d => d.id));
    const q = buildQueue(data, ids, now);
    const learn = q.learning.length + q.laterLearning.length;
    return { new: q.new.length, learning: learn, review: q.review.length, total: q.new.length + learn + q.review.length };
  }

  /* ---------- Stats ---------- */
  function streak(data, now) {
    now = now || Date.now();
    const days = new Set((data.reviews || []).map(r => dayKey(r.t)));
    let d = startOfDay(now), n = 0;
    if (!days.has(dayKey(d))) d = addDays(d, -1); // today not done yet: streak still alive from yesterday
    while (days.has(dayKey(d + 3600 * 1000))) { n++; d = addDays(d, -1); }
    return { days: n, doneToday: days.has(dayKey(now)) };
  }

  function accuracy(reviews, sinceTs) {
    const rs = reviews.filter(r => r.t >= (sinceTs || 0));
    if (!rs.length) return null;
    return Math.round(100 * rs.filter(r => r.g > 1).length / rs.length);
  }

  const api = {
    schedule, newSrs, previewInterval, buildQueue, dueSummary, subtreeIds, units, todayCounts,
    streak, accuracy, dayKey, startOfDay, addDays, fmtDays, MIN, DAY, LEARN_AHEAD
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SRS = api;
})(typeof window !== 'undefined' ? window : globalThis);
