/* Recall — renderer. Plain JS, no framework. All user text is escaped via esc(). */
(function () {
  'use strict';

  const api = window.api || browserApi();
  const esc = Fmt.esc;
  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const now = () => Date.now();

  let data = null;
  let route = { view: 'home' };
  let session = null;          // active study session
  let saveTimer = null;
  let dueCache = null;
  let shortcutStatus = null;
  let doneTimer = null;
  const imp = { text: '', format: 'auto', deckId: null, tags: '', reverse: false, rows: [], label: 'Paste', parsedFormat: null };

  /* ====================================================================== */
  /* Data                                                                   */
  /* ====================================================================== */
  function defaults() {
    return {
      version: 1, decks: [], cards: [], batches: [], reviews: [],
      settings: {
        theme: 'dark', cardFont: 28, notifyEnabled: true, notifyTime: '19:00', shortcut: 'CommandOrControl+Shift+R',
        launchAtLogin: true, closeToTray: true, typeAnswer: false, showIntervals: true, csvExplained: false
      }
    };
  }

  function migrate(d) {
    const base = defaults();
    d = Object.assign(base, d || {});
    d.settings = Object.assign(defaults().settings, d.settings || {});
    ['decks', 'cards', 'batches', 'reviews'].forEach(k => { if (!Array.isArray(d[k])) d[k] = []; });
    d.decks.forEach(dk => {
      if (dk.newPerDay == null) dk.newPerDay = 20;
      if (dk.reviewsPerDay == null) dk.reviewsPerDay = 200;
      if (dk.sourceLink == null) dk.sourceLink = '';
    });
    d.cards.forEach(c => { if (!Array.isArray(c.tags)) c.tags = []; if (!c.srs) c.srs = SRS.newSrs(); if (c.reverse && !c.srsR) c.srsR = SRS.newSrs(); });
    return d;
  }

  function sampleDeck(d) {
    const deck = newDeck('Getting started', null);
    d.decks.push(deck);
    const t = now();
    [
      ['What does **Space** do while studying?', 'Flips the card.\nThen grade with **1** Again · **2** Hard · **3** Good · **4** Easy'],
      ['How do I import cards from NotebookLM?', 'Ask NotebookLM for flashcards as `question | answer` lines (or a table), copy, then use **Paste import**.'],
      ['Show a code block on a card', '```\ninterface g0/1\n ip address 10.0.0.1 255.255.255.0\n no shutdown\n```'],
      ['Private IPv4 ranges', '| Range | CIDR |\n|---|---|\n| 10.0.0.0 – 10.255.255.255 | /8 |\n| 172.16.0.0 – 172.31.255.255 | /12 |\n| 192.168.0.0 – 192.168.255.255 | /16 |'],
      ['What is **Cram mode** for?', 'Drilling a whole deck or tag ignoring the schedule — e.g. the night before an exam. It does not change your review dates.']
    ].forEach(([f, b], i) => d.cards.push(newCard(deck.id, f, b, ['tutorial'], null, t, i)));
  }

  function newDeck(name, parentId) {
    return { id: uid(), name: name.trim(), parentId: parentId || null, sourceLink: '', newPerDay: 20, reviewsPerDay: 200, createdAt: now() };
  }
  function newCard(deckId, front, back, tags, batchId, createdAt, order, reverse) {
    const c = { id: uid(), deckId, front, back, tags: tags || [], flagged: false, reverse: !!reverse, batchId: batchId || null, createdAt: createdAt || now(), order: order || 0, srs: SRS.newSrs() };
    if (reverse) c.srsR = SRS.newSrs();
    return c;
  }

  function save(immediate) {
    dueCache = null;
    clearTimeout(saveTimer);
    const run = () => api.save(data).catch(e => toast('Could not save: ' + e.message));
    if (immediate) return run();
    saveTimer = setTimeout(run, 250);
  }

  const deckById = id => data.decks.find(d => d.id === id);
  const cardById = id => data.cards.find(c => c.id === id);
  function deckPath(deck) {
    const parts = [];
    let d = deck, guard = 0;
    while (d && guard++ < 50) { parts.unshift(d.name); d = d.parentId ? deckById(d.parentId) : null; }
    return parts.join(' › ');
  }
  function tree() {
    const out = [];
    const byParent = {};
    data.decks.forEach(d => { const k = d.parentId && deckById(d.parentId) ? d.parentId : ''; (byParent[k] = byParent[k] || []).push(d); });
    const walk = (pid, depth) => (byParent[pid] || []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      .forEach(d => { out.push({ deck: d, depth }); walk(d.id, depth + 1); });
    walk('', 0);
    return out;
  }
  const subtree = id => SRS.subtreeIds(data.decks, id);
  const cardsIn = ids => data.cards.filter(c => ids.has(c.deckId));
  function due(deckId) {
    dueCache = dueCache || {};
    const k = deckId || '*';
    if (!dueCache[k]) dueCache[k] = SRS.dueSummary(data, deckId, now());
    return dueCache[k];
  }
  function allTags() {
    const s = new Set();
    data.cards.forEach(c => c.tags.forEach(t => s.add(t)));
    return Array.from(s).sort();
  }
  const parseTags = s => String(s || '').split(/[\s,;]+/).map(t => t.replace(/^#/, '').trim()).filter(Boolean);
  const uniq = a => Array.from(new Set(a));

  /* ====================================================================== */
  /* Rendering                                                              */
  /* ====================================================================== */
  function applyTheme() {
    let t = data.settings.theme;
    if (t === 'system') t = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    document.documentElement.style.setProperty('--card-font', (data.settings.cardFont || 28) + 'px');
  }

  function go(r) {
    if (route.view === 'study' && r.view !== 'study') endSession();
    route = r;
    render();
    $('#main').scrollTop = 0;
  }

  function render() {
    dueCache = null;
    document.body.classList.toggle('studying', route.view === 'study');
    renderSidebar();
    const v = { home: viewHome, deck: viewDeck, import: viewImport, study: viewStudy, search: viewSearch, stats: viewStats, settings: viewSettings }[route.view] || viewHome;
    v();
  }

  function renderSidebar() {
    if (route.view === 'study') return;
    const total = due(null).total;
    const nav = (view, label, extra) => `<button data-act="nav" data-view="${view}" class="${route.view === view ? 'active' : ''}">${label}${extra || ''}</button>`;
    $('#sidebar').innerHTML = `
      <div class="brand"><span class="brand-dot"></span>Recall</div>
      <div class="nav">
        ${nav('home', 'Home', total ? `<span class="count">${total} due</span>` : '')}
        ${nav('import', 'Paste import')}
        ${nav('search', 'Search cards')}
        ${nav('stats', 'Stats')}
        ${nav('settings', 'Settings')}
      </div>
      <div class="side-head">Decks <button class="icon-btn" data-act="new-deck" title="New deck" aria-label="New deck">＋</button></div>
      <div class="tree">
        ${tree().map(({ deck, depth }) => {
          const n = due(deck.id).total;
          return `<button class="deck-link ${route.view === 'deck' && route.deckId === deck.id ? 'active' : ''}" data-act="open-deck" data-id="${deck.id}" style="padding-left:${10 + depth * 16}px" title="${esc(deckPath(deck))}">
            <span class="name">${esc(deck.name)}</span>${n ? `<span class="due">${n}</span>` : ''}</button>`;
        }).join('') || '<div class="muted small" style="padding:8px 10px">No decks yet</div>'}
      </div>`;
  }

  const countsCells = s => `<td class="num n-new">${s.new || '·'}</td><td class="num n-learn">${s.learning || '·'}</td><td class="num n-rev">${s.review || '·'}</td>`;

  /* ---------------- Home ---------------- */
  function viewHome() {
    const total = due(null);
    const st = SRS.streak(data, now());
    const todayKey = SRS.dayKey(now());
    const today = data.reviews.filter(r => SRS.dayKey(r.t) === todayKey).length;
    const rows = tree();
    $('#main').innerHTML = `<div class="page">
      <div class="hero card-panel">
        <div>
          <div class="muted small" style="font-weight:600;text-transform:uppercase;letter-spacing:.06em">Due today</div>
          <div class="big-num">${total.total}</div>
          <div class="small muted"><span class="n-new">${total.new} new</span> · <span class="n-learn">${total.learning} learning</span> · <span class="n-rev">${total.review} review</span></div>
        </div>
        <div class="stack" style="gap:6px">
          <button class="btn primary big" data-act="study-all" ${total.total ? '' : 'disabled'}>Start today's review</button>
          <span class="small muted">${shortcutLabel() ? `Shortcut: <span class="kbd">${esc(shortcutLabel())}</span> from anywhere` : ''}</span>
        </div>
        <div class="spacer"></div>
        <div class="stat"><div class="label">Streak</div><div class="value">${st.days}<span class="small muted"> day${st.days === 1 ? '' : 's'}</span></div><div class="sub">${st.doneToday ? 'Done today ✓' : st.days ? 'Review today to keep it' : 'Start one today'}</div></div>
        <div class="stat"><div class="label">Reviewed today</div><div class="value">${today}</div></div>
      </div>

      <div class="page-head" style="margin-top:26px"><h1 style="font-size:19px">Decks</h1><div class="spacer"></div>
        <button class="btn" data-act="cram-setup">Cram…</button>
        <button class="btn" data-act="nav" data-view="import">Paste import</button>
        <button class="btn primary" data-act="new-deck">New deck</button></div>
      ${rows.length ? `<div class="card-panel" style="padding:6px 8px"><table class="list">
        <thead><tr><th>Deck</th><th class="num">New</th><th class="num">Learn</th><th class="num">Due</th><th class="num">Accuracy</th><th></th></tr></thead>
        <tbody>${rows.map(({ deck, depth }) => {
          const s = due(deck.id);
          const acc = deckAccuracy(deck.id);
          return `<tr class="clickable" data-act="open-deck" data-id="${deck.id}">
            <td><span class="indent" style="width:${depth * 18}px"></span>${depth ? '<span class="muted">↳ </span>' : ''}<b>${esc(deck.name)}</b></td>
            ${countsCells(s)}
            <td class="num">${acc == null ? '<span class="muted">—</span>' : acc + '%'}</td>
            <td class="num" style="white-space:nowrap">
              ${deck.sourceLink ? `<button class="btn sm" data-act="open-source" data-id="${deck.id}" title="${esc(deck.sourceLink)}">Open source ↗</button>` : ''}
              <button class="btn sm ${s.total ? 'primary' : ''}" data-act="study-deck" data-id="${deck.id}" ${s.total ? '' : 'disabled'}>Study</button>
            </td></tr>`;
        }).join('')}</tbody></table></div>`
        : `<div class="card-panel empty"><p style="font-size:17px;color:var(--text)">No decks yet.</p>
           <p>Create a deck, or paste flashcards straight from NotebookLM.</p>
           <div class="row" style="justify-content:center"><button class="btn primary" data-act="nav" data-view="import">Paste import</button><button class="btn" data-act="new-deck">New deck</button><button class="btn ghost" data-act="add-sample">Add a sample deck</button></div></div>`}
    </div>`;
  }

  function shortcutLabel() {
    const s = data.settings.shortcut;
    if (!s || (shortcutStatus && !shortcutStatus.ok)) return '';
    return s.replace('CommandOrControl', 'Ctrl').replace(/\+/g, '+');
  }

  function deckAccuracy(deckId, days) {
    const ids = subtree(deckId);
    const since = now() - (days || 30) * SRS.DAY;
    return SRS.accuracy(data.reviews.filter(r => ids.has(r.k) && !r.cram), since);
  }

  /* ---------------- Deck ---------------- */
  function viewDeck() {
    const deck = deckById(route.deckId);
    if (!deck) return go({ view: 'home' });
    const tab = route.tab || 'cards';
    const s = due(deck.id);
    const parent = deck.parentId ? deckById(deck.parentId) : null;
    $('#main').innerHTML = `<div class="page">
      <div class="page-head">
        <h1>${parent ? `<span class="crumb">${esc(deckPath(parent))} › </span>` : ''}${esc(deck.name)}</h1>
        <button class="icon-btn" data-act="edit-deck" data-id="${deck.id}" title="Deck settings" aria-label="Deck settings">⚙</button>
        <div class="spacer"></div>
        ${deck.sourceLink ? `<button class="btn" data-act="open-source" data-id="${deck.id}" title="${esc(deck.sourceLink)}">Open source ↗</button>` : `<button class="btn ghost" data-act="edit-deck" data-id="${deck.id}">Add source link</button>`}
        <button class="btn primary" data-act="study-deck" data-id="${deck.id}" ${s.total ? '' : 'disabled'}>Study ${s.total ? `(${s.total})` : ''}</button>
      </div>
      <div class="row" style="margin-bottom:6px">
        <span class="small"><span class="n-new">${s.new} new</span> · <span class="n-learn">${s.learning} learning</span> · <span class="n-rev">${s.review} review</span> due today
        <span class="muted"> · limits ${deck.newPerDay} new / ${deck.reviewsPerDay} reviews per day</span></span>
        <div class="spacer"></div>
        <button class="btn sm" data-act="add-card" data-id="${deck.id}">Add card</button>
        <button class="btn sm" data-act="import-into" data-id="${deck.id}">Paste import</button>
        <button class="btn sm" data-act="cram-deck" data-id="${deck.id}">Cram</button>
        <button class="btn sm" data-act="new-subdeck" data-id="${deck.id}">New sub-deck</button>
        <button class="btn sm" data-act="export-csv" data-id="${deck.id}">Export CSV</button>
      </div>
      <div class="tabs">
        ${[['cards', 'Cards'], ['history', 'Import history'], ['stats', 'Stats']].map(([k, l]) => `<button data-act="deck-tab" data-tab="${k}" class="${tab === k ? 'active' : ''}">${l}</button>`).join('')}
      </div>
      <div id="deck-tab"></div>
    </div>`;
    if (tab === 'cards') renderCardsTab(deck);
    else if (tab === 'history') renderHistoryTab(deck);
    else renderDeckStats(deck);
  }

  function filterCards(cards, q) {
    const terms = String(q || '').toLowerCase().match(/\S+/g) || [];
    const t = now(), eod = SRS.addDays(t, 1);
    return cards.filter(c => terms.every(term => {
      if (term.startsWith('tag:')) return c.tags.some(x => x.toLowerCase() === term.slice(4));
      if (term === 'is:flagged' || term === 'is:confusing') return c.flagged;
      if (term === 'is:new') return c.srs.state === 'new';
      if (term === 'is:due') return c.srs.state !== 'new' && c.srs.due < eod;
      if (term === 'is:reverse') return c.reverse;
      return (c.front + '\n' + c.back + '\n' + c.tags.join(' ')).toLowerCase().includes(term);
    }));
  }

  function stateLabel(srs) {
    if (!srs || srs.state === 'new') return '<span class="n-new">new</span>';
    if (srs.state !== 'review') return '<span class="n-learn">learning</span>';
    const days = Math.round((SRS.startOfDay(srs.due) - SRS.startOfDay(now())) / SRS.DAY);
    return days <= 0 ? '<span class="n-rev">due</span>' : `<span class="muted">in ${SRS.fmtDays(days)}</span>`;
  }

  function cardRows(cards, showDeck) {
    const limit = route.limit || 200;
    return cards.slice(0, limit).map(c => `<tr class="clickable" data-act="edit-card" data-id="${c.id}">
      <td><div class="cell-clip">${esc(Fmt.plain(c.front))}</div></td>
      <td><div class="cell-clip muted">${esc(Fmt.plain(c.back))}</div></td>
      ${showDeck ? `<td class="small muted">${esc(deckPath(deckById(c.deckId)) || '')}</td>` : ''}
      <td>${c.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}${c.reverse ? '<span class="tag" title="Also tested back → front">⇄</span>' : ''}</td>
      <td class="small">${stateLabel(c.srs)}</td>
      <td style="white-space:nowrap">
        <button class="icon-btn" data-act="toggle-flag" data-id="${c.id}" title="${c.flagged ? 'Unflag' : 'Flag as confusing'}">${c.flagged ? '<span class="badge flag">confusing</span>' : '⚑'}</button>
        <button class="icon-btn" data-act="delete-card" data-id="${c.id}" title="Delete card" aria-label="Delete card">✕</button>
      </td></tr>`).join('') + (cards.length > limit ? `<tr><td colspan="6" style="text-align:center"><button class="btn sm" data-act="more">Show more (${cards.length - limit} hidden)</button></td></tr>` : '');
  }

  function renderCardsTab(deck) {
    const ids = route.noSub ? new Set([deck.id]) : subtree(deck.id);
    const all = cardsIn(ids).sort((a, b) => (a.createdAt - b.createdAt) || (a.order - b.order));
    const list = filterCards(all, route.q);
    const hasSub = data.decks.some(d => d.parentId === deck.id);
    const tags = uniq(all.flatMap(c => c.tags)).sort();
    $('#deck-tab').innerHTML = `
      <div class="row" style="margin-bottom:12px">
        <input type="search" id="card-search" placeholder="Search…   try tag:exam1  is:flagged  is:due  is:new" value="${esc(route.q || '')}" style="flex:1;min-width:260px">
        <select id="quick-filter" aria-label="Quick filter">
          <option value="">Quick filter…</option>
          <option value="is:flagged">Confusing (flagged)</option><option value="is:due">Due</option><option value="is:new">New</option><option value="is:reverse">Reverse cards</option>
          ${tags.map(t => `<option value="tag:${esc(t)}">Tag: ${esc(t)}</option>`).join('')}
        </select>
        ${hasSub ? `<label class="check small"><input type="checkbox" id="incl-sub" ${route.noSub ? '' : 'checked'}> Include sub-decks</label>` : ''}
      </div>
      <div class="row small muted" style="margin-bottom:8px">${list.length} of ${all.length} cards
        <div class="spacer"></div>
        ${list.length ? `<button class="btn sm" data-act="bulk-tag">Tag these…</button><button class="btn sm" data-act="bulk-reverse">Reverse these</button><button class="btn sm" data-act="cram-filtered">Cram these</button>` : ''}
      </div>
      ${list.length ? `<div class="card-panel" style="padding:4px 8px"><table class="list">
        <thead><tr><th>Front</th><th>Back</th>${''}<th>Tags</th><th>Status</th><th></th></tr></thead>
        <tbody>${cardRows(list, false)}</tbody></table></div>`
      : `<div class="card-panel empty">${all.length ? 'No cards match.' : 'This deck is empty. <button class="btn sm primary" data-act="import-into" data-id="' + deck.id + '">Paste import</button> or <button class="btn sm" data-act="add-card" data-id="' + deck.id + '">Add card</button>'}</div>`}`;
    const si = $('#card-search');
    si.addEventListener('input', debounce(() => { route.q = si.value; route.limit = 0; const pos = si.selectionStart; renderCardsTab(deck); const n = $('#card-search'); n.focus(); n.setSelectionRange(pos, pos); }, 180));
    $('#quick-filter').addEventListener('change', e => { if (e.target.value) { route.q = e.target.value; renderCardsTab(deck); } });
    const inc = $('#incl-sub');
    if (inc) inc.addEventListener('change', () => { route.noSub = !inc.checked; renderCardsTab(deck); });
    route._filtered = list.map(c => c.id);
  }

  function renderHistoryTab(deck) {
    const ids = subtree(deck.id);
    const batches = data.batches.filter(b => ids.has(b.deckId)).sort((a, b) => b.createdAt - a.createdAt);
    $('#deck-tab').innerHTML = batches.length ? `<div class="card-panel" style="padding:4px 8px"><table class="list">
      <thead><tr><th>When</th><th>Source</th><th>Deck</th><th class="num">Cards left</th><th></th></tr></thead>
      <tbody>${batches.map(b => {
        const left = data.cards.filter(c => c.batchId === b.id).length;
        return `<tr><td>${esc(new Date(b.createdAt).toLocaleString())}</td><td>${esc(b.label)}</td><td class="small muted">${esc(deckPath(deckById(b.deckId)) || '—')}</td>
          <td class="num">${left} / ${b.count}</td>
          <td class="num"><button class="btn sm" data-act="view-batch" data-id="${b.id}">View</button> <button class="btn sm danger" data-act="undo-batch" data-id="${b.id}" ${left ? '' : 'disabled'}>Undo import</button></td></tr>`;
      }).join('')}</tbody></table></div>`
      : '<div class="card-panel empty">No imports into this deck yet.</div>';
  }

  function renderDeckStats(deck) {
    const ids = subtree(deck.id);
    const cards = cardsIn(ids);
    const revs = data.reviews.filter(r => ids.has(r.k));
    const by = { new: 0, learning: 0, review: 0, mature: 0 };
    SRS.units(cards).forEach(u => {
      const st = u.srs.state;
      if (st === 'new') by.new++; else if (st !== 'review') by.learning++; else if (u.srs.interval >= 21) by.mature++; else by.review++;
    });
    const acc = deckAccuracy(deck.id), acc7 = deckAccuracy(deck.id, 7);
    $('#deck-tab').innerHTML = `
      <div class="grid cols-4">
        ${statBox('Accuracy (30d)', acc == null ? '—' : acc + '%', acc7 == null ? '' : `Last 7 days: ${acc7}%`)}
        ${statBox('Reviews', revs.filter(r => !r.cram).length, `${revs.filter(r => r.cram).length} in cram mode`)}
        ${statBox('Cards', cards.length, `${cards.filter(c => c.flagged).length} flagged confusing`)}
        ${statBox('Mature', by.mature, `${by.new} new · ${by.learning} learning · ${by.review} young`)}
      </div>
      <h3 style="margin:24px 0 10px">Hardest cards in this deck</h3>
      ${hardestTable(hardestCards(ids, 15))}`;
  }

  const statBox = (label, value, sub) => `<div class="card-panel stat"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub || '&nbsp;'}</div></div>`;

  /* ---------------- Import ---------------- */
  function viewImport() {
    if (route.deckId) imp.deckId = route.deckId;
    if (imp.deckId && !deckById(imp.deckId)) imp.deckId = null;
    const opts = tree().map(({ deck, depth }) => `<option value="${deck.id}" ${imp.deckId === deck.id ? 'selected' : ''}>${'  '.repeat(depth)}${esc(deck.name)}</option>`).join('');
    $('#main').innerHTML = `<div class="page">
      <div class="page-head"><h1>Paste import</h1><div class="spacer"></div>
        <button class="btn" data-act="import-file">Import .csv file…</button>
        <button class="btn ghost" data-act="import-help">Formats &amp; NotebookLM tips</button></div>
      <textarea id="imp-text" class="import-box" spellcheck="false" placeholder="Paste cards here. Any of these work:

What is a /26 subnet mask? | 255.255.255.192
What does DHCP stand for?	Dynamic Host Configuration Protocol   (tab — copied from a table)

Q: Default administrative distance of OSPF?
A: 110

Front: Command to show the routing table
Back: \`show ip route\`

front,back
&quot;Port for HTTPS&quot;,443">${esc(imp.text)}</textarea>
      <div class="import-meta">
        <label class="field" style="min-width:240px">Into deck
          <select id="imp-deck"><option value="">— Choose a deck —</option>${opts}<option value="__new">＋ New deck…</option></select></label>
        <label class="field" style="min-width:200px">Format
          <select id="imp-format">${['auto', 'pipe', 'tab', 'qa', 'frontback', 'csv', 'markdown'].map(f => `<option value="${f}" ${imp.format === f ? 'selected' : ''}>${f === 'auto' ? 'Auto-detect' : esc(Parser.FORMAT_LABELS[f])}</option>`).join('')}</select></label>
        <label class="field" style="min-width:200px;flex:1">Add tags to all <span class="hint">space separated, e.g. exam1 week3</span>
          <input type="text" id="imp-tags" value="${esc(imp.tags)}" placeholder="optional"></label>
        <label class="check" style="margin-top:20px"><input type="checkbox" id="imp-reverse" ${imp.reverse ? 'checked' : ''}> Also create reverse cards</label>
      </div>
      <div id="imp-preview"></div>
    </div>`;
    const ta = $('#imp-text');
    ta.addEventListener('input', debounce(() => { imp.text = ta.value; imp.label = 'Paste'; reparse(); }, 220));
    $('#imp-format').addEventListener('change', e => { imp.format = e.target.value; reparse(); });
    $('#imp-tags').addEventListener('input', e => { imp.tags = e.target.value; });
    $('#imp-reverse').addEventListener('change', e => { imp.reverse = e.target.checked; });
    $('#imp-deck').addEventListener('change', async e => {
      if (e.target.value === '__new') {
        const d = await deckDialog(null);
        if (d) imp.deckId = d.id;
        route.deckId = imp.deckId; viewImport(); renderSidebar(); return;
      }
      imp.deckId = e.target.value || null; route.deckId = imp.deckId;
      remarkDups(); renderPreview();
    });
    reparse(true);
    if (!imp.text) ta.focus();
  }

  function reparse(keepRows) {
    if (keepRows && imp.rows.length && imp._parsedText === imp.text && imp._parsedFmt === imp.format) { renderPreview(); return; }
    const res = Parser.parse(imp.text, imp.format);
    imp.parsedFormat = res;
    imp._parsedText = imp.text; imp._parsedFmt = imp.format;
    imp.rows = res.cards.map(c => Object.assign(c, { id: uid() }));
    remarkDups(true);
    renderPreview();
  }

  function remarkDups(resetInclude) {
    const existing = imp.deckId ? data.cards.filter(c => c.deckId === imp.deckId) : [];
    Parser.markDuplicates(imp.rows, existing);
    imp.rows.forEach(r => {
      if (resetInclude || r.include == null || r._autoInclude) {
        r.include = !r.error && r.dup !== 'exact' && r.dup !== 'paste';
        r._autoInclude = true;
      }
    });
  }

  function rowStatus(r) {
    if (r.error) return `<span class="badge err" title="${esc(r.error)}">Couldn't parse</span>`;
    if (r.dup === 'exact') return '<span class="badge warn" title="Same question and answer already in this deck">Duplicate in deck</span>';
    if (r.dup === 'paste') return '<span class="badge warn" title="Appears earlier in this paste">Repeated in paste</span>';
    if (r.dup === 'front') return '<span class="badge warn" title="Same question exists in this deck with a different answer">Similar question exists</span>';
    return '<span class="badge ok">OK</span>';
  }

  function renderPreview() {
    const box = $('#imp-preview');
    if (!box) return;
    const rows = imp.rows;
    if (!imp.text.trim()) { box.innerHTML = ''; return; }
    const errs = rows.filter(r => r.error).length;
    const dups = rows.filter(r => r.dup === 'exact' || r.dup === 'paste').length;
    const incl = rows.filter(r => r.include && !r.error).length;
    const fmt = imp.parsedFormat;
    box.innerHTML = `
      <div class="row" style="margin-bottom:10px">
        <span>Detected: <b>${esc(fmt ? fmt.label : '—')}</b> · ${rows.length - errs} card${rows.length - errs === 1 ? '' : 's'}</span>
        ${errs ? `<span class="badge err">${errs} line${errs === 1 ? '' : 's'} couldn't be parsed</span>` : ''}
        ${dups ? `<span class="badge warn">${dups} duplicate${dups === 1 ? '' : 's'} skipped</span>` : ''}
        <div class="spacer"></div>
        ${errs ? '<button class="btn sm" data-act="imp-drop-errors">Remove unparsed lines</button>' : ''}
        <button class="btn sm ghost" data-act="imp-clear">Clear</button>
        <button class="btn primary" data-act="imp-commit" ${incl && imp.deckId ? '' : 'disabled'}>${imp.deckId ? `Import ${incl} card${incl === 1 ? '' : 's'}` : 'Choose a deck first'}</button>
      </div>
      ${rows.length ? `<div class="preview-wrap"><table class="preview">
        <thead><tr><th style="width:34px" title="Include">✓</th><th style="width:44px">Line</th><th>Front</th><th>Back</th><th style="width:130px">Tags</th><th style="width:150px">Status</th><th style="width:34px"></th></tr></thead>
        <tbody>${rows.map(r => `<tr data-row="${r.id}" class="${r.error ? 'err' : r.dup === 'exact' || r.dup === 'paste' ? 'dup' : ''} ${r.include && !r.error ? '' : 'excluded'}">
          <td><input type="checkbox" data-field="include" ${r.include && !r.error ? 'checked' : ''} ${r.error ? 'disabled' : ''} aria-label="Include row"></td>
          <td class="ln">${r.line || ''}</td>
          <td>${r.error ? `<div class="raw">${esc(r.raw)}</div>` : ''}<textarea data-field="front" rows="${Math.min(6, Math.max(1, r.front.split('\n').length))}" placeholder="Front">${esc(r.front)}</textarea></td>
          <td><textarea data-field="back" rows="${Math.min(6, Math.max(1, r.back.split('\n').length))}" placeholder="Back">${esc(r.back)}</textarea></td>
          <td><input type="text" data-field="tags" value="${esc(r.tags.join(' '))}"></td>
          <td class="status">${rowStatus(r)}${r.error ? `<div class="small muted" style="margin-top:4px">${esc(r.error)} — fill in front &amp; back to keep it</div>` : ''}</td>
          <td><button class="icon-btn" data-act="imp-del-row" data-id="${r.id}" title="Delete row" aria-label="Delete row">✕</button></td>
        </tr>`).join('')}</tbody></table></div>
        <div class="legend muted" style="margin-top:8px"><span><span class="badge err">red</span> couldn't parse — edit or delete</span><span><span class="badge warn">yellow</span> duplicate — skipped unless you tick it</span><span>Formatting: **bold**, \`code\`, \`\`\` blocks, | tables |</span></div>`
      : '<div class="card-panel empty">Nothing detected yet.</div>'}`;

    box.querySelectorAll('tr[data-row]').forEach(tr => {
      const r = imp.rows.find(x => x.id === tr.dataset.row);
      tr.addEventListener('input', e => {
        const f = e.target.dataset.field;
        if (!f || f === 'include') return;
        if (f === 'tags') r.tags = parseTags(e.target.value); else r[f] = e.target.value;
        if (r.error && r.front.trim() && r.back.trim()) { r.error = null; r.include = true; r._autoInclude = false; refreshRow(tr, r); updateCommit(); }
      });
      tr.addEventListener('change', e => {
        if (e.target.dataset.field === 'include') { r.include = e.target.checked; r._autoInclude = false; tr.classList.toggle('excluded', !r.include); updateCommit(); }
        else if (e.target.dataset.field === 'front' || e.target.dataset.field === 'back') { remarkDups(); refreshRow(tr, r); updateCommit(); }
      });
    });
  }

  function refreshRow(tr, r) {
    tr.className = `${r.error ? 'err' : r.dup === 'exact' || r.dup === 'paste' ? 'dup' : ''} ${r.include && !r.error ? '' : 'excluded'}`;
    tr.querySelector('.status').innerHTML = rowStatus(r);
    const cb = tr.querySelector('[data-field=include]');
    cb.disabled = !!r.error; cb.checked = r.include && !r.error;
    const raw = tr.querySelector('.raw');
    if (raw && !r.error) raw.remove();
  }
  function updateCommit() {
    const b = $('[data-act=imp-commit]');
    if (!b) return;
    const n = imp.rows.filter(r => r.include && !r.error && r.front.trim() && r.back.trim()).length;
    b.disabled = !n || !imp.deckId;
    b.textContent = imp.deckId ? `Import ${n} card${n === 1 ? '' : 's'}` : 'Choose a deck first';
  }

  function commitImport() {
    const deck = deckById(imp.deckId);
    if (!deck) return toast('Choose a deck first');
    const rows = imp.rows.filter(r => r.include && !r.error && r.front.trim() && r.back.trim());
    if (!rows.length) return;
    const extra = parseTags(imp.tags);
    const batch = { id: uid(), deckId: deck.id, createdAt: now(), label: imp.label === 'Paste' ? `Paste (${imp.parsedFormat ? imp.parsedFormat.label : ''})` : imp.label, count: rows.length };
    const t = now();
    rows.forEach((r, i) => data.cards.push(newCard(deck.id, r.front.trim(), r.back.trim(), uniq(r.tags.concat(extra)), batch.id, t, i, imp.reverse)));
    data.batches.push(batch);
    save(true);
    imp.text = ''; imp.rows = []; imp.label = 'Paste'; imp._parsedText = null;
    go({ view: 'deck', deckId: deck.id, tab: 'cards' });
    toast(`Imported ${rows.length} card${rows.length === 1 ? '' : 's'} into ${deck.name}`, { label: 'Undo', fn: () => undoBatch(batch.id, true) });
  }

  async function undoBatch(id, skipConfirm) {
    const b = data.batches.find(x => x.id === id);
    if (!b) return;
    const n = data.cards.filter(c => c.batchId === id).length;
    if (!skipConfirm && !(await confirmDialog('Undo this import?', `This deletes the ${n} card${n === 1 ? '' : 's'} from “${esc(b.label)}” (${esc(new Date(b.createdAt).toLocaleString())}), including their review progress.`, 'Delete ' + n + ' cards'))) return;
    const gone = new Set(data.cards.filter(c => c.batchId === id).map(c => c.id));
    data.cards = data.cards.filter(c => !gone.has(c.id));
    data.reviews = data.reviews.filter(r => !gone.has(r.c));
    data.batches = data.batches.filter(x => x.id !== id);
    save(true); render();
    toast(`Removed ${gone.size} imported card${gone.size === 1 ? '' : 's'}`);
  }

  /* ---------------- Study ---------------- */
  function startSession(opts) {
    session = Object.assign({ mode: 'normal', revealed: false, typed: '', history: [], seq: 0, done: 0, correct: 0, current: null, last: null, startedAt: now() }, opts);
    if (session.mode === 'cram') {
      if (!session.queue.length) { toast('Nothing to cram here'); session = null; return; }
      session.total = session.queue.length;
    }
    session.counts = { new: 0, learning: 0, review: 0 };
    if (route.view !== 'study') { route = { view: 'study' }; document.body.classList.add('studying'); }
    $('#main').scrollTop = 0;
    nextCard();
  }

  function studyAll() { startSession({ deckIds: new Set(data.decks.map(d => d.id)), label: "Today's review" }); }
  function studyDeck(id) { const d = deckById(id); if (d) startSession({ deckIds: subtree(id), label: deckPath(d) }); }

  function cramUnits(cards, opts) {
    let us = SRS.units(cards).filter(u => opts.reverse !== false || u.dir === 0).map(u => ({ cardId: u.card.id, dir: u.dir }));
    for (let i = us.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [us[i], us[j]] = [us[j], us[i]]; }
    return us;
  }
  function startCram(cards, label) { startSession({ mode: 'cram', queue: cramUnits(cards, {}), label: 'Cram · ' + label }); }

  function endSession() { session = null; clearInterval(doneTimer); doneTimer = null; }

  function unitSrs(cardId, dir) { const c = cardById(cardId); return c ? (dir ? c.srsR || SRS.newSrs() : c.srs) : null; }

  function nextCard() {
    if (!session) return;
    clearInterval(doneTimer); doneTimer = null;
    session.revealed = false; session.typed = '';
    if (session.mode === 'cram') {
      while (session.queue.length && !cardById(session.queue[0].cardId)) session.queue.shift();
      session.current = session.queue[0] || null;
      return viewStudy();
    }
    const t = now();
    const q = SRS.buildQueue(data, session.deckIds, t);
    session.counts = { new: q.new.length, learning: q.learning.length + q.laterLearning.length, review: q.review.length };
    const isLast = u => session.last && u.card.id === session.last.cardId && u.dir === session.last.dir;
    const pick = list => list.find(u => !isLast(u)) || null;
    let u = null, kind = null;
    if (q.learning.length) { u = pick(q.learning); kind = 'learning'; }
    if (!u) {
      const preferNew = q.new.length && (!q.review.length || session.seq % 4 === 3);
      if (preferNew) { u = pick(q.new); kind = 'new'; }
      if (!u && q.review.length) { u = pick(q.review); kind = 'review'; }
      if (!u && q.new.length) { u = pick(q.new); kind = 'new'; }
    }
    if (!u && q.learning.length) { u = q.learning[0]; kind = 'learning'; }
    if (!u && q.laterLearning.length && q.laterLearning[0].srs.due - t <= SRS.LEARN_AHEAD) {
      u = pick(q.laterLearning) || q.laterLearning[0]; kind = 'learning';
    }
    session.current = u ? { cardId: u.card.id, dir: u.dir, kind } : null;
    session.nextLater = !u && q.laterLearning.length ? q.laterLearning[0].srs.due : null;
    viewStudy();
    if (!u && session.nextLater) doneTimer = setInterval(() => { if (route.view === 'study' && session && !session.current && now() >= session.nextLater) nextCard(); else if (route.view === 'study') updateWaitLabel(); }, 5000);
  }

  function updateWaitLabel() {
    const el = $('#wait-label');
    if (el && session && session.nextLater) el.textContent = fmtWait(session.nextLater - now());
  }
  const fmtWait = ms => ms <= 0 ? 'now' : ms < 60000 ? 'in under a minute' : 'in ' + Math.ceil(ms / 60000) + ' min';

  function viewStudy() {
    if (!session) return go({ view: 'home' });
    const cur = session.current;
    const c = cur && cardById(cur.cardId);
    const counts = session.mode === 'cram'
      ? `<span>${session.queue.length} left</span><span class="muted" style="font-weight:400">of ${session.total}</span>`
      : `<span class="n-new ${cur && cur.kind === 'new' ? 'cur' : ''}" title="New">${session.counts.new}</span><span class="n-learn ${cur && cur.kind === 'learning' ? 'cur' : ''}" title="Learning">${session.counts.learning}</span><span class="n-rev ${cur && cur.kind === 'review' ? 'cur' : ''}" title="Review">${session.counts.review}</span>`;
    const top = `<div class="study-top">
      <button class="btn sm ghost" data-act="exit-study" title="Exit (Esc)">← Exit</button>
      <b style="color:var(--text)">${esc(session.label)}</b>
      <div class="counts">${counts}</div>
      <div class="spacer"></div>
      ${c ? `<label class="check small" title="Type your answer before flipping (T)"><input type="checkbox" id="type-toggle" ${data.settings.typeAnswer ? 'checked' : ''}> Type answer</label>
      <button class="btn sm ghost" data-act="study-flag" title="Flag as confusing (F)">${c.flagged ? '<span class="badge flag">⚑ confusing</span>' : '⚑ Flag'}</button>
      <button class="btn sm ghost" data-act="study-edit" title="Edit card (E)">✎ Edit</button>` : ''}
      ${session.history.length ? '<button class="btn sm ghost" data-act="study-undo" title="Undo last grade (Ctrl+Z)">↶ Undo</button>' : ''}
    </div>`;

    if (!c) {
      const acc = session.done ? Math.round(100 * session.correct / session.done) : null;
      $('#main').innerHTML = `<div class="study">${top}<div class="study-body"><div class="done-screen">
        <h2>${session.nextLater ? 'Nothing due right now' : session.mode === 'cram' ? 'Cram session complete' : 'All done for today'}</h2>
        <p class="muted">${session.done} card${session.done === 1 ? '' : 's'} studied this session${acc != null ? ` · ${acc}% not “Again”` : ''}.</p>
        ${session.nextLater ? `<p>Learning cards come back <b id="wait-label">${fmtWait(session.nextLater - now())}</b>. Leave this open and they'll appear automatically.</p>` : ''}
        <div class="row" style="justify-content:center;margin-top:18px">
          <button class="btn primary" data-act="exit-study">Back home</button>
          ${session.mode !== 'cram' && session.deckIds.size ? '<button class="btn" data-act="cram-session">Cram these decks anyway</button>' : ''}
        </div></div></div></div>`;
      return;
    }

    const front = cur.dir ? c.back : c.front, back = cur.dir ? c.front : c.back;
    const srs = unitSrs(cur.cardId, cur.dir);
    const typing = data.settings.typeAnswer;
    const meta = [deckPath(deckById(c.deckId)), cur.dir ? 'reverse' : '', ...c.tags].filter(Boolean).map(esc).join(' · ');
    let foot;
    if (!session.revealed) {
      foot = `<button class="btn primary big" data-act="reveal" style="min-width:260px">Show answer <span class="kbd" style="color:inherit;border-color:currentColor">Space</span></button>`;
    } else {
      const labels = ['Again', 'Hard', 'Good', 'Easy'];
      foot = `<div class="grades">${labels.map((l, i) => {
        const g = i + 1;
        const ivl = session.mode === 'cram' ? ['soon', 'later', 'done', 'done'][i] : data.settings.showIntervals ? SRS.previewInterval(srs, g, now()) : '';
        return `<button class="grade g${g}" data-act="grade" data-g="${g}"><b>${l}</b><small><span class="kbd">${g}</span> ${esc(ivl)}</small></button>`;
      }).join('')}</div>`;
    }
    $('#main').innerHTML = `<div class="study">${top}
      <div class="study-body"><div class="flashcard">
        <div class="meta">${meta}</div>
        <div class="side rich">${Fmt.render(front)}</div>
        ${typing && !session.revealed ? `<input type="text" id="typed" class="typed-input" placeholder="Type your answer, then press Enter" autocomplete="off" spellcheck="false">` : ''}
        ${session.revealed ? `<hr class="divider"><div class="side rich">${Fmt.render(back)}</div>${typing ? compareHtml(session.typed, back) : ''}` : ''}
      </div></div>
      <div class="study-foot">${foot}</div></div>`;
    const ti = $('#typed');
    if (ti) {
      ti.focus();
      ti.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); session.typed = ti.value; reveal(); } });
    }
    const tt = $('#type-toggle');
    if (tt) tt.addEventListener('change', () => { data.settings.typeAnswer = tt.checked; save(); viewStudy(); });
  }

  function normAnswer(s) { return Fmt.plain(s).toLowerCase().replace(/[^\p{L}\p{N}\s./:-]/gu, ' ').replace(/\s+/g, ' ').trim(); }
  function lev(a, b) {
    if (a === b) return 0;
    a = a.slice(0, 400); b = b.slice(0, 400);
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[b.length];
  }
  function compareHtml(typed, correct) {
    const a = normAnswer(typed), b = normAnswer(correct);
    if (!a) return `<div class="compare"><div class="verdict no">No answer typed</div></div>`;
    const sim = b ? 1 - lev(a, b) / Math.max(a.length, b.length) : 0;
    const verdict = a === b ? ['ok', 'Correct ✓'] : sim >= 0.8 ? ['close', `Close — ${Math.round(sim * 100)}% match`] : ['no', `Not quite — ${Math.round(sim * 100)}% match`];
    const typedWords = new Set(a.split(' '));
    const correctWords = new Set(b.split(' '));
    const yours = typed.split(/(\s+)/).map(w => /^\s+$/.test(w) ? w : `<span class="${correctWords.has(normAnswer(w)) ? 'w-hit' : 'w-miss'}">${esc(w)}</span>`).join('');
    const missing = b.split(' ').filter(w => w && !typedWords.has(w));
    return `<div class="compare card-panel"><div class="verdict ${verdict[0]}">${verdict[1]}</div>
      <div class="small muted">Your answer</div><div class="yours">${yours}</div>
      ${missing.length && verdict[0] !== 'ok' ? `<div class="small muted" style="margin-top:8px">Missing words</div><div>${uniq(missing).slice(0, 30).map(w => `<span class="w-need">${esc(w)}</span>`).join(' ')}</div>` : ''}
      <div class="small muted" style="margin-top:8px">Grade yourself honestly — the comparison is a guide, not the judge.</div></div>`;
  }

  function reveal() {
    if (!session || !session.current || session.revealed) return;
    const ti = $('#typed');
    if (ti) session.typed = ti.value;
    session.revealed = true;
    viewStudy();
  }

  function grade(g) {
    if (!session || !session.current || !session.revealed) return;
    const cur = session.current;
    const c = cardById(cur.cardId);
    if (!c) return nextCard();
    const t = now();
    session.done++; if (g > 1) session.correct++;
    session.seq++;
    session.last = { cardId: cur.cardId, dir: cur.dir };
    if (session.mode === 'cram') {
      const item = session.queue.shift();
      session.history.push({ cram: true, item, g, logLen: data.reviews.length });
      if (g === 1) session.queue.splice(Math.min(3, session.queue.length), 0, item);
      else if (g === 2) session.queue.splice(Math.min(Math.max(6, Math.floor(session.queue.length / 2)), session.queue.length), 0, item);
      data.reviews.push({ c: c.id, d: cur.dir, g, t, k: c.deckId, cram: true });
      save();
      return nextCard();
    }
    const prev = Object.assign({}, unitSrs(cur.cardId, cur.dir));
    const ns = SRS.schedule(prev, g, t);
    if (cur.dir) c.srsR = ns; else c.srs = ns;
    data.reviews.push({ c: c.id, d: cur.dir, g, t, k: c.deckId, n: prev.state === 'new' ? 1 : 0, rv: prev.state === 'review' ? 1 : 0 });
    session.history.push({ cardId: c.id, dir: cur.dir, prev, logLen: data.reviews.length - 1, g });
    save();
    nextCard();
  }

  function undoGrade() {
    if (!session || !session.history.length) return;
    const h = session.history.pop();
    data.reviews.splice(h.logLen, 1);
    session.done = Math.max(0, session.done - 1); if (h.g > 1) session.correct = Math.max(0, session.correct - 1);
    if (h.cram) {
      const i = session.queue.findIndex(x => x === h.item);
      if (i >= 0) session.queue.splice(i, 1);
      session.queue.unshift(h.item);
      session.current = h.item;
    } else {
      const c = cardById(h.cardId);
      if (c) { if (h.dir) c.srsR = h.prev; else c.srs = h.prev; }
      session.current = { cardId: h.cardId, dir: h.dir, kind: h.prev.state === 'new' ? 'new' : h.prev.state === 'review' ? 'review' : 'learning' };
      const q = SRS.buildQueue(data, session.deckIds, now());
      session.counts = { new: q.new.length, learning: q.learning.length + q.laterLearning.length, review: q.review.length };
    }
    session.revealed = true; session.last = null;
    save(); viewStudy();
  }

  /* ---------------- Search ---------------- */
  function viewSearch() {
    const list = route.q ? filterCards(data.cards, route.q) : [];
    $('#main').innerHTML = `<div class="page">
      <div class="page-head"><h1>Search cards</h1></div>
      <input type="search" id="g-search" placeholder="Search all decks…   try tag:weak  is:flagged  is:due" value="${esc(route.q || '')}" style="margin-bottom:14px">
      <div id="g-results">${route.q ? (list.length ? `<div class="row small muted" style="margin-bottom:8px">${list.length} card${list.length === 1 ? '' : 's'}<div class="spacer"></div><button class="btn sm" data-act="bulk-tag">Tag these…</button><button class="btn sm" data-act="cram-filtered">Cram these</button></div>
        <div class="card-panel" style="padding:4px 8px"><table class="list"><thead><tr><th>Front</th><th>Back</th><th>Deck</th><th>Tags</th><th>Status</th><th></th></tr></thead><tbody>${cardRows(list, true)}</tbody></table></div>` : '<div class="card-panel empty">No matches.</div>')
        : `<div class="muted">Quick filters: ${['is:flagged', 'is:due', 'is:new', ...allTags().slice(0, 12).map(t => 'tag:' + t)].map(f => `<button class="btn sm" data-act="search-preset" data-q="${esc(f)}">${esc(f)}</button>`).join(' ')}</div>`}</div>
    </div>`;
    route._filtered = list.map(c => c.id);
    const si = $('#g-search');
    si.focus(); si.setSelectionRange(si.value.length, si.value.length);
    si.addEventListener('input', debounce(() => { route.q = si.value; route.limit = 0; viewSearch(); }, 200));
  }

  /* ---------------- Stats ---------------- */
  function hardestCards(ids, n) {
    const stats = {};
    data.reviews.forEach(r => {
      if (ids && !ids.has(r.k)) return;
      const s = stats[r.c] || (stats[r.c] = { total: 0, again: 0 });
      s.total++; if (r.g === 1) s.again++;
    });
    return data.cards.filter(c => (!ids || ids.has(c.deckId)) && stats[c.id] && stats[c.id].again > 0)
      .map(c => {
        const s = stats[c.id];
        const lapses = (c.srs.lapses || 0) + ((c.srsR && c.srsR.lapses) || 0);
        const rate = s.again / s.total;
        return { card: c, again: s.again, total: s.total, lapses, rate, score: rate * Math.min(1, s.total / 4) * 2 + lapses * 0.5 + s.again * 0.15 + (c.flagged ? 0.3 : 0) };
      })
      .sort((a, b) => b.score - a.score).slice(0, n || 25);
  }

  function hardestTable(list) {
    if (!list.length) return '<div class="card-panel empty">No struggles recorded yet — cards you press “Again” on will show up here.</div>';
    return `<div class="card-panel" style="padding:4px 8px"><table class="list">
      <thead><tr><th>Card</th><th>Deck</th><th class="num">Again</th><th class="num">Lapses</th><th class="num">Miss rate</th><th></th></tr></thead>
      <tbody>${list.map(h => `<tr class="clickable" data-act="edit-card" data-id="${h.card.id}">
        <td><div class="cell-clip">${esc(Fmt.plain(h.card.front))}</div></td>
        <td class="small muted">${esc(deckPath(deckById(h.card.deckId)) || '')}</td>
        <td class="num">${h.again}/${h.total}</td><td class="num">${h.lapses}</td><td class="num">${Math.round(h.rate * 100)}%</td>
        <td style="white-space:nowrap"><button class="icon-btn" data-act="toggle-flag" data-id="${h.card.id}" title="Flag as confusing">${h.card.flagged ? '<span class="badge flag">confusing</span>' : '⚑'}</button></td>
      </tr>`).join('')}</tbody></table></div>`;
  }

  function viewStats() {
    const st = SRS.streak(data, now());
    const days = {};
    data.reviews.forEach(r => { const k = SRS.dayKey(r.t); days[k] = (days[k] || 0) + 1; });
    // best streak
    const keys = Object.keys(days).sort();
    let best = 0, run = 0, prevT = null;
    keys.forEach(k => { const t = new Date(k + 'T12:00:00').getTime(); run = prevT && Math.round((t - prevT) / SRS.DAY) === 1 ? run + 1 : 1; best = Math.max(best, run); prevT = t; });
    const span = 30, bars = [];
    for (let i = span - 1; i >= 0; i--) { const k = SRS.dayKey(SRS.addDays(now(), -i) + 3600e3 * 5); bars.push({ k, n: days[k] || 0 }); }
    const max = Math.max(1, ...bars.map(b => b.n));
    const last30 = bars.reduce((a, b) => a + b.n, 0);
    const accAll = SRS.accuracy(data.reviews.filter(r => !r.cram), now() - 30 * SRS.DAY);
    const hard = hardestCards(null, 25);
    route._filtered = hard.map(h => h.card.id);
    $('#main').innerHTML = `<div class="page">
      <div class="page-head"><h1>Stats</h1></div>
      <div class="grid cols-4">
        ${statBox('Current streak', st.days + ' <span class="small muted">days</span>', st.doneToday ? 'Done today ✓' : 'Not yet today')}
        ${statBox('Best streak', best + ' <span class="small muted">days</span>')}
        ${statBox('Reviews (30d)', last30, `${(last30 / span).toFixed(1)} per day`)}
        ${statBox('Accuracy (30d)', accAll == null ? '—' : accAll + '%', 'answers that weren’t “Again”')}
      </div>
      <div class="card-panel" style="margin-top:14px">
        <div class="small muted" style="font-weight:600">Reviews per day — last 30 days</div>
        <div class="bars">${bars.map(b => `<div class="bar ${b.n ? '' : 'zero'}" style="height:${Math.max(2, (b.n / max) * 100)}%" title="${b.k}: ${b.n} reviews"></div>`).join('')}</div>
        <div class="bar-axis"><span>${bars[0].k}</span><span>today</span></div>
      </div>
      <h3 style="margin:26px 0 10px">Accuracy per deck</h3>
      ${data.decks.length ? `<div class="card-panel" style="padding:4px 8px"><table class="list"><thead><tr><th>Deck</th><th class="num">Reviews (30d)</th><th>Accuracy (30d)</th><th class="num">Due today</th></tr></thead><tbody>
        ${tree().map(({ deck, depth }) => {
          const ids = subtree(deck.id);
          const n = data.reviews.filter(r => ids.has(r.k) && !r.cram && r.t >= now() - 30 * SRS.DAY).length;
          const a = deckAccuracy(deck.id);
          return `<tr class="clickable" data-act="open-deck" data-id="${deck.id}"><td><span class="indent" style="width:${depth * 18}px"></span>${esc(deck.name)}</td><td class="num">${n}</td>
            <td>${a == null ? '<span class="muted">—</span>' : `<div class="row" style="flex-wrap:nowrap"><div class="meter" style="flex:1"><i style="width:${a}%"></i></div><span style="width:42px;text-align:right">${a}%</span></div>`}</td>
            <td class="num">${due(deck.id).total}</td></tr>`;
        }).join('')}</tbody></table></div>` : '<div class="card-panel empty">No decks yet.</div>'}
      <div class="row" style="margin:26px 0 10px"><h3 style="margin:0">Hardest cards</h3><div class="spacer"></div>
        ${hard.length ? `<button class="btn sm" data-act="tag-weak">Tag all as “weak”</button><button class="btn sm primary" data-act="cram-filtered">Cram these</button>` : ''}</div>
      ${hardestTable(hard)}
    </div>`;
  }

  /* ---------------- Settings ---------------- */
  async function viewSettings() {
    const s = data.settings;
    const info = await api.info().catch(() => ({}));
    if (route.view !== 'settings') return;
    $('#main').innerHTML = `<div class="page" style="max-width:760px">
      <div class="page-head"><h1>Settings</h1></div>
      <div class="stack">
        <div class="card-panel stack">
          <b>Appearance</b>
          <div class="form-grid">
            <label class="field">Theme <select data-set="theme"><option value="dark">Dark</option><option value="light">Light</option><option value="system">Match Windows</option></select></label>
            <label class="field">Card text size: <span id="font-val">${s.cardFont}px</span><input type="range" min="18" max="44" step="1" data-set="cardFont" value="${s.cardFont}"></label>
          </div>
        </div>
        <div class="card-panel stack">
          <b>Study</b>
          <label class="check"><input type="checkbox" data-set="typeAnswer" ${s.typeAnswer ? 'checked' : ''}> Type-the-answer mode by default</label>
          <label class="check"><input type="checkbox" data-set="showIntervals" ${s.showIntervals ? 'checked' : ''}> Show next interval on grade buttons</label>
          <div class="small muted">Daily new/review limits are set per deck (⚙ on a deck). A new day starts at 4 am, so late-night study counts for the evening before.</div>
        </div>
        <div class="card-panel stack">
          <b>Reminders &amp; shortcut</b>
          <label class="check"><input type="checkbox" data-set="notifyEnabled" ${s.notifyEnabled ? 'checked' : ''}> Daily desktop notification</label>
          <div class="row"><label class="field" style="max-width:220px">Time <input type="time" data-set="notifyTime" value="${esc(s.notifyTime)}"></label><button class="btn sm" data-act="test-notify" style="margin-top:20px">Send a test notification</button></div>
          <div class="small muted">If the reminder time has already passed when Recall starts, you get the reminder right away (once per day).</div>
          <label class="field">Global shortcut to open today's review <span class="hint">Electron format, e.g. CommandOrControl+Shift+R. Leave empty to disable. Note: while Recall runs, this key is taken from every other app (Ctrl+Shift+R is normally “hard reload” in browsers).</span>
            <div class="row"><input type="text" data-set="shortcut" value="${esc(s.shortcut)}" style="max-width:300px"><button class="btn sm" data-act="apply-shortcut">Apply</button><span id="sc-status" class="small">${shortcutStatusHtml()}</span></div></label>
          <label class="check"><input type="checkbox" data-set="launchAtLogin" ${s.launchAtLogin ? 'checked' : ''}> Start Recall in the tray when Windows starts</label>
          <label class="check"><input type="checkbox" data-set="closeToTray" ${s.closeToTray ? 'checked' : ''}> Closing the window keeps Recall running in the tray</label>
          <div class="small muted">Reminders and the shortcut only work while Recall is running (in the tray). Turning both options above off means no reminders after you close the window.</div>
        </div>
        <div class="card-panel stack">
          <b>Data</b>
          <div class="small">Everything is stored locally in<br><code style="user-select:all">${esc(info.dataFile || 'browser storage')}</code><br><span class="muted">A backup copy (.bak) is kept next to it. Use “Export CSV” on a deck to back up or move cards to Anki.</span></div>
          <div class="small muted">On first run Recall adds a Start Menu shortcut (Windows needs one to show notifications). Apart from that, Recall only reads a CSV you pick in the Open dialog and only writes where you choose in the Save dialog. It never runs terminal commands.</div>
        </div>
      </div></div>`;
    $('[data-set=theme]').value = s.theme;
    $$('[data-set]').forEach(el => {
      const ev = el.type === 'range' || el.type === 'text' ? 'input' : 'change';
      el.addEventListener(ev, async () => {
        const k = el.dataset.set;
        const v = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
        s[k] = v;
        if (k === 'cardFont') $('#font-val').textContent = v + 'px';
        applyTheme();
        if (k === 'shortcut') { save(); return; }
        await save(true);
        if (['notifyEnabled', 'notifyTime', 'launchAtLogin'].includes(k)) await applySettings();
      });
    });
  }
  function shortcutStatusHtml() {
    if (!shortcutStatus) return '';
    if (!shortcutStatus.accel) return '<span class="muted">Disabled</span>';
    return shortcutStatus.ok ? '<span class="badge ok">Active</span>' : `<span class="badge err">${esc(shortcutStatus.error || 'Failed')}</span>`;
  }
  async function applySettings() {
    try { shortcutStatus = await api.applySettings(); } catch (_) { shortcutStatus = null; }
    const el = $('#sc-status');
    if (el) el.innerHTML = shortcutStatusHtml();
  }

  /* ====================================================================== */
  /* Dialogs                                                                */
  /* ====================================================================== */
  function modal(html, opts) {
    opts = opts || {};
    return new Promise(resolve => {
      const root = $('#modal-root');
      const back = document.createElement('div');
      back.className = 'modal-back';
      back.innerHTML = `<div class="modal ${opts.wide ? 'wide' : ''}" role="dialog" aria-modal="true">${html}</div>`;
      root.appendChild(back);
      const close = val => { back.remove(); document.removeEventListener('keydown', onKey, true); resolve(val); };
      const onKey = e => {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(null); }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { const p = back.querySelector('[data-m=ok]'); if (p) { e.preventDefault(); p.click(); } }
      };
      document.addEventListener('keydown', onKey, true);
      back.addEventListener('mousedown', e => { if (e.target === back) close(null); });
      back.addEventListener('click', e => {
        const b = e.target.closest('[data-m]');
        if (!b) return;
        const m = b.dataset.m;
        if (m === 'cancel') return close(null);
        const r = opts.onAction ? opts.onAction(m, back) : m;
        if (r !== false && r !== undefined) close(r);
      });
      if (opts.onOpen) opts.onOpen(back);
      const f = back.querySelector('[autofocus]') || back.querySelector('input,textarea,select,button');
      if (f) setTimeout(() => f.focus(), 0);
    });
  }

  function confirmDialog(title, bodyHtml, okLabel, danger) {
    return modal(`<div class="modal-head">${esc(title)}</div><div class="modal-body">${bodyHtml}</div>
      <div class="modal-foot"><button class="btn" data-m="cancel">Cancel</button><button class="btn ${danger === false ? 'primary' : 'primary'}" data-m="ok" autofocus>${esc(okLabel || 'OK')}</button></div>`)
      .then(r => r === 'ok');
  }

  function promptDialog(title, label, value) {
    return modal(`<div class="modal-head">${esc(title)}</div><div class="modal-body"><label class="field">${esc(label)}<input type="text" id="pd" value="${esc(value || '')}" autofocus></label></div>
      <div class="modal-foot"><button class="btn" data-m="cancel">Cancel</button><button class="btn primary" data-m="ok">OK</button></div>`,
      { onAction: (m, el) => el.querySelector('#pd').value, onOpen: el => el.querySelector('#pd').addEventListener('keydown', e => { if (e.key === 'Enter') el.querySelector('[data-m=ok]').click(); }) });
  }

  function deckDialog(deck, parentId) {
    const isNew = !deck;
    const d = deck || { name: '', parentId: parentId || null, sourceLink: '', newPerDay: 20, reviewsPerDay: 200 };
    const excluded = deck ? subtree(deck.id) : new Set();
    const parents = tree().filter(x => !excluded.has(x.deck.id));
    return modal(`<div class="modal-head">${isNew ? 'New deck' : 'Deck settings'}</div>
      <div class="modal-body"><div class="form-grid">
        <label class="field full">Name <span class="hint">Tip: type “Networking > Subnetting” to create a sub-deck path in one go</span><input type="text" id="dk-name" value="${esc(d.name)}" autofocus></label>
        <label class="field full">Parent deck <select id="dk-parent"><option value="">— None (top level) —</option>${parents.map(({ deck: p, depth }) => `<option value="${p.id}" ${d.parentId === p.id ? 'selected' : ''}>${'  '.repeat(depth)}${esc(p.name)}</option>`).join('')}</select></label>
        <label class="field full">Source link <span class="hint">e.g. your NotebookLM notebook URL — shown as an “Open source” button</span><input type="url" id="dk-link" value="${esc(d.sourceLink)}" placeholder="https://notebooklm.google.com/notebook/…"></label>
        <label class="field">New cards per day <input type="number" id="dk-new" min="0" max="9999" value="${d.newPerDay}"></label>
        <label class="field">Max reviews per day <input type="number" id="dk-rev" min="0" max="99999" value="${d.reviewsPerDay}"></label>
        <div class="small muted full" id="dk-err"></div>
      </div></div>
      <div class="modal-foot">${isNew ? '' : '<button class="btn danger" data-m="delete">Delete deck…</button>'}<div class="spacer"></div><button class="btn" data-m="cancel">Cancel</button><button class="btn primary" data-m="ok">${isNew ? 'Create' : 'Save'}</button></div>`,
      {
        onOpen: el => el.querySelector('#dk-name').addEventListener('keydown', e => { if (e.key === 'Enter') el.querySelector('[data-m=ok]').click(); }),
        onAction: (m, el) => {
          if (m === 'delete') return 'delete';
          const name = el.querySelector('#dk-name').value.trim();
          const link = el.querySelector('#dk-link').value.trim();
          const err = el.querySelector('#dk-err');
          if (!name) { err.innerHTML = '<span class="badge err">Give the deck a name</span>'; return false; }
          if (link && !/^https?:\/\/\S+$/i.test(link)) { err.innerHTML = '<span class="badge err">Source link must start with http:// or https://</span>'; return false; }
          return { name, parentId: el.querySelector('#dk-parent').value || null, sourceLink: link, newPerDay: Math.max(0, parseInt(el.querySelector('#dk-new').value, 10) || 0), reviewsPerDay: Math.max(0, parseInt(el.querySelector('#dk-rev').value, 10) || 0) };
        }
      }).then(async r => {
        if (!r) return null;
        if (r === 'delete') { await deleteDeck(deck); return null; }
        // "A > B > C" creates intermediate decks
        const parts = r.name.split(/\s*[>›]\s*/).filter(Boolean);
        let pid = r.parentId;
        for (let i = 0; i < parts.length - 1; i++) {
          let ex = data.decks.find(x => (x.parentId || null) === (pid || null) && x.name.toLowerCase() === parts[i].toLowerCase());
          if (!ex) { ex = newDeck(parts[i], pid); data.decks.push(ex); }
          pid = ex.id;
        }
        const target = deck || newDeck(parts[parts.length - 1], pid);
        Object.assign(target, { name: parts[parts.length - 1], parentId: pid, sourceLink: r.sourceLink, newPerDay: r.newPerDay, reviewsPerDay: r.reviewsPerDay });
        if (isNew) data.decks.push(target);
        save(true);
        render();
        return target;
      });
  }

  async function deleteDeck(deck) {
    const ids = subtree(deck.id);
    const n = data.cards.filter(c => ids.has(c.deckId)).length;
    const subs = ids.size - 1;
    if (!(await confirmDialog('Delete deck?', `Delete <b>${esc(deckPath(deck))}</b>${subs ? ` and its ${subs} sub-deck${subs === 1 ? '' : 's'}` : ''}, including <b>${n} card${n === 1 ? '' : 's'}</b> and their history? This can't be undone. Consider “Export CSV” first.`, 'Delete deck'))) return;
    data.decks = data.decks.filter(d => !ids.has(d.id));
    const gone = new Set(data.cards.filter(c => ids.has(c.deckId)).map(c => c.id));
    data.cards = data.cards.filter(c => !gone.has(c.id));
    data.reviews = data.reviews.filter(r => !gone.has(r.c));
    data.batches = data.batches.filter(b => !ids.has(b.deckId));
    save(true);
    go({ view: 'home' });
    toast('Deck deleted');
  }

  function cardDialog(card, deckId) {
    const isNew = !card;
    const c = card || { front: '', back: '', tags: [], reverse: false, flagged: false, deckId };
    const opts = tree().map(({ deck, depth }) => `<option value="${deck.id}" ${c.deckId === deck.id ? 'selected' : ''}>${'  '.repeat(depth)}${esc(deck.name)}</option>`).join('');
    const stats = card ? data.reviews.filter(r => r.c === card.id) : [];
    return modal(`<div class="modal-head">${isNew ? 'Add card' : 'Edit card'}</div>
      <div class="modal-body"><div class="form-grid">
        <label class="field">Front<textarea id="cd-front" rows="5" autofocus>${esc(c.front)}</textarea></label>
        <label class="field">Back<textarea id="cd-back" rows="5">${esc(c.back)}</textarea></label>
        <div class="preview-box rich" id="cd-pf"></div><div class="preview-box rich" id="cd-pb"></div>
        <div class="small muted full">**bold** · *italic* · \`inline code\` · \`\`\` on its own line for a code block · | a | b | rows for a table · Enter for a new line</div>
        <label class="field">Deck<select id="cd-deck">${opts}</select></label>
        <label class="field">Tags <span class="hint">space separated</span><input type="text" id="cd-tags" value="${esc(c.tags.join(' '))}" placeholder="exam1 weak"></label>
        <div class="row full">
          <label class="check"><input type="checkbox" id="cd-rev" ${c.reverse ? 'checked' : ''}> Reverse card (also test back → front)</label>
          <label class="check"><input type="checkbox" id="cd-flag" ${c.flagged ? 'checked' : ''}> Flag as confusing</label>
        </div>
        ${card ? `<div class="small muted full">${stats.length} review${stats.length === 1 ? '' : 's'} · ${stats.filter(r => r.g === 1).length} “Again” · lapses ${c.srs.lapses || 0} · ease ${(c.srs.ease || 2.5).toFixed(2)} · ${c.batchId ? 'from an import' : 'added manually'}</div>` : ''}
        <div class="full" id="cd-err"></div>
      </div></div>
      <div class="modal-foot">${isNew ? '' : '<button class="btn danger" data-m="delete">Delete</button>'}<div class="spacer"></div>
        <span class="small muted">Ctrl+Enter to save</span><button class="btn" data-m="cancel">Cancel</button>
        ${isNew ? '<button class="btn" data-m="again">Save &amp; add another</button>' : ''}<button class="btn primary" data-m="ok">Save</button></div>`,
      {
        wide: true,
        onOpen: el => {
          const upd = () => { el.querySelector('#cd-pf').innerHTML = Fmt.render(el.querySelector('#cd-front').value) || '<span class="muted small">Preview</span>'; el.querySelector('#cd-pb').innerHTML = Fmt.render(el.querySelector('#cd-back').value) || '<span class="muted small">Preview</span>'; };
          el.querySelector('#cd-front').addEventListener('input', upd); el.querySelector('#cd-back').addEventListener('input', upd); upd();
        },
        onAction: (m, el) => {
          if (m === 'delete') return 'delete';
          const v = { front: el.querySelector('#cd-front').value.trim(), back: el.querySelector('#cd-back').value.trim(), deckId: el.querySelector('#cd-deck').value, tags: uniq(parseTags(el.querySelector('#cd-tags').value)), reverse: el.querySelector('#cd-rev').checked, flagged: el.querySelector('#cd-flag').checked, again: m === 'again' };
          if (!v.front || !v.back) { el.querySelector('#cd-err').innerHTML = '<span class="badge err">Front and back are both required</span>'; return false; }
          if (!v.deckId) { el.querySelector('#cd-err').innerHTML = '<span class="badge err">Create a deck first</span>'; return false; }
          return v;
        }
      }).then(async r => {
        if (!r) return null;
        if (r === 'delete') { await deleteCard(card.id); return null; }
        if (isNew) {
          const nc = newCard(r.deckId, r.front, r.back, r.tags, null, now(), 0, r.reverse);
          nc.flagged = r.flagged;
          data.cards.push(nc);
        } else {
          Object.assign(card, { front: r.front, back: r.back, deckId: r.deckId, tags: r.tags, reverse: r.reverse, flagged: r.flagged, updatedAt: now() });
          if (card.reverse && !card.srsR) card.srsR = SRS.newSrs();
        }
        save(true);
        if (route.view === 'study') viewStudy(); else render();
        if (r.again) return cardDialog(null, r.deckId);
        if (isNew) toast('Card added');
        return true;
      });
  }

  async function deleteCard(id) {
    const c = cardById(id);
    if (!c) return;
    const idx = data.cards.indexOf(c);
    data.cards.splice(idx, 1);
    const logs = data.reviews.filter(r => r.c === id);
    data.reviews = data.reviews.filter(r => r.c !== id);
    save(true);
    if (route.view === 'study' && session) { if (session.mode === 'cram') session.queue = session.queue.filter(u => u.cardId !== id); session.history = session.history.filter(h => (h.cardId || (h.item && h.item.cardId)) !== id); nextCard(); }
    else render();
    toast('Card deleted', { label: 'Undo', fn: () => { data.cards.splice(idx, 0, c); data.reviews.push(...logs); data.reviews.sort((a, b) => a.t - b.t); save(true); render(); } });
  }

  async function cramSetup(presetDeck) {
    const tags = allTags();
    const r = await modal(`<div class="modal-head">Cram mode</div>
      <div class="modal-body stack">
        <div class="small muted">Drill every card in a deck or tag, ignoring the schedule. Cards you miss come back a few cards later. Your normal review dates are not changed.</div>
        <label class="field">Deck <select id="cr-deck"><option value="">— Any deck —</option>${tree().map(({ deck, depth }) => `<option value="${deck.id}" ${presetDeck === deck.id ? 'selected' : ''}>${'  '.repeat(depth)}${esc(deck.name)}</option>`).join('')}</select></label>
        <label class="field">Tag <select id="cr-tag"><option value="">— Any tag —</option>${tags.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}</select></label>
        <label class="check"><input type="checkbox" id="cr-flag"> Only cards flagged “confusing”</label>
        <label class="check"><input type="checkbox" id="cr-rev" checked> Include reverse directions</label>
        <div id="cr-err"></div>
      </div>
      <div class="modal-foot"><button class="btn" data-m="cancel">Cancel</button><button class="btn primary" data-m="ok">Start cram</button></div>`,
      {
        onAction: (m, el) => {
          const deckId = el.querySelector('#cr-deck').value, tag = el.querySelector('#cr-tag').value;
          let cards = deckId ? cardsIn(subtree(deckId)) : data.cards.slice();
          if (tag) cards = cards.filter(c => c.tags.includes(tag));
          if (el.querySelector('#cr-flag').checked) cards = cards.filter(c => c.flagged);
          if (!cards.length) { el.querySelector('#cr-err').innerHTML = '<span class="badge err">No cards match</span>'; return false; }
          const label = [deckId ? deckById(deckId).name : '', tag ? '#' + tag : ''].filter(Boolean).join(' ') || 'All cards';
          return { cards, label, reverse: el.querySelector('#cr-rev').checked };
        }
      });
    if (r) startSession({ mode: 'cram', queue: cramUnits(r.cards, { reverse: r.reverse }), label: 'Cram · ' + r.label });
  }

  async function explainFileAccess(kind) {
    if (data.settings.csvExplained) return true;
    const ok = await confirmDialog('About file access', `<p>${kind === 'import' ? 'To import a CSV, Recall opens a standard Windows <b>Open</b> dialog. It reads <b>only the one file you pick</b> — nothing else on your PC.' : 'To export, Recall opens a standard Windows <b>Save</b> dialog and writes <b>only the file you name</b>.'}</p>
      <p class="muted small">This is the only time Recall touches files outside its own data folder. It never runs terminal commands. You won't see this note again.</p>`, 'Continue', false);
    if (ok) { data.settings.csvExplained = true; save(); }
    return ok;
  }

  async function importFile() {
    if (!(await explainFileAccess('import'))) return;
    try {
      const f = await api.openCSV();
      if (!f) return;
      imp.text = f.text; imp.label = 'File: ' + f.name; imp.format = 'auto';
      imp._parsedText = null;
      viewImport();
      toast(`Loaded ${f.name}`);
    } catch (e) { toast('Could not read file: ' + e.message); }
  }

  async function exportCSV(deckId) {
    const deck = deckById(deckId);
    const cards = cardsIn(subtree(deckId)).sort((a, b) => (a.createdAt - b.createdAt) || (a.order - b.order));
    if (!cards.length) return toast('This deck has no cards to export');
    const withTags = await modal(`<div class="modal-head">Export “${esc(deck.name)}” to CSV</div>
      <div class="modal-body stack"><div>${cards.length} card${cards.length === 1 ? '' : 's'}${data.decks.some(d => d.parentId === deckId) ? ' (including sub-decks)' : ''}.</div>
      <label class="check"><input type="checkbox" id="ex-tags"> Include a tags column (Anki can map it to Tags)</label>
      <div class="small muted">Formatting is exported as written (e.g. **bold**). Review history isn't included.</div></div>
      <div class="modal-foot"><button class="btn" data-m="cancel">Cancel</button><button class="btn primary" data-m="ok">Choose where to save…</button></div>`,
      { onAction: (m, el) => ({ tags: el.querySelector('#ex-tags').checked }) });
    if (!withTags) return;
    if (!(await explainFileAccess('export'))) return;
    try {
      const name = await api.saveCSV(deckPath(deck).replace(/ › /g, ' - '), Parser.toCSV(cards, withTags.tags));
      if (name) toast('Exported ' + name);
    } catch (e) { toast('Export failed: ' + e.message); }
  }

  function importHelp() {
    modal(`<div class="modal-head">Import formats &amp; NotebookLM tips</div><div class="modal-body stack small">
      <div><b>Fastest NotebookLM workflow</b><br>In your notebook's chat, ask:<pre style="white-space:pre-wrap;user-select:all;background:var(--code-bg);padding:10px;border-radius:8px">Make 30 flashcards from my sources. Output ONLY lines in the format: question | answer. One card per line, no numbering, no headings. Use \`backticks\` for commands.</pre>
      Copy the reply → paste here. Then copy the notebook URL from your browser into the deck's <b>Source link</b>.</div>
      <div>NotebookLM's built-in Flashcards view doesn't offer a copy/export of all cards at once, so asking the chat for text is the reliable route. Tables NotebookLM produces also paste fine (tab-separated or markdown tables are both detected).</div>
      <div><b>Recognised formats</b><table class="list"><tbody>
        <tr><td><code>question | answer</code></td><td>One per line. Splits at the first “ | ”, so pipes in commands in the answer survive. Write <code>\\|</code> for a literal pipe in the question. Optional tags: <code>q | a || exam1 weak</code></td></tr>
        <tr><td>Tab-separated</td><td>Copied from Excel, Google Sheets, Word or a web table. A 3rd column becomes tags.</td></tr>
        <tr><td><code>Q:</code> / <code>A:</code></td><td>Blocks; answers can span several lines. “**Q:**”, “1. Q:” and “Question:” also work. A blank line ends an answer (except inside a code block).</td></tr>
        <tr><td><code>Front:</code> / <code>Back:</code></td><td>Same as above. Optional <code>Tags:</code> line.</td></tr>
        <tr><td>CSV</td><td><code>front,back[,tags]</code>; a header row is skipped automatically. Quoted fields may contain commas and line breaks.</td></tr>
        <tr><td>Markdown table</td><td><code>| Question | Answer |</code> rows.</td></tr>
      </tbody></table></div>
      <div>Line breaks inside a single-line format: use <code>&lt;br&gt;</code> or <code>\\n</code>.</div>
      </div><div class="modal-foot"><button class="btn primary" data-m="ok">Got it</button></div>`, { wide: true });
  }

  /* ====================================================================== */
  /* Actions & keyboard                                                     */
  /* ====================================================================== */
  const actions = {
    'nav': el => go({ view: el.dataset.view }),
    'open-deck': el => go({ view: 'deck', deckId: el.dataset.id, tab: 'cards' }),
    'deck-tab': el => { route.tab = el.dataset.tab; viewDeck(); },
    'new-deck': () => deckDialog(null).then(d => d && go({ view: 'deck', deckId: d.id })),
    'new-subdeck': el => deckDialog(null, el.dataset.id).then(d => d && go({ view: 'deck', deckId: d.id })),
    'edit-deck': el => deckDialog(deckById(el.dataset.id)),
    'add-sample': () => { sampleDeck(data); save(true); render(); },
    'open-source': async el => { const d = deckById(el.dataset.id); if (d && d.sourceLink && !(await api.openLink(d.sourceLink))) toast('That link is not a valid web address'); },
    'study-all': () => studyAll(),
    'study-deck': el => studyDeck(el.dataset.id),
    'cram-setup': () => cramSetup(),
    'cram-deck': el => cramSetup(el.dataset.id),
    'cram-filtered': () => { const cards = (route._filtered || []).map(cardById).filter(Boolean); startCram(cards, route.view === 'stats' ? 'hardest cards' : route.q || 'selection'); },
    'cram-session': () => { const cards = cardsIn(session.deckIds); startCram(cards, session.label); },
    'add-card': el => cardDialog(null, el.dataset.id),
    'edit-card': el => cardDialog(cardById(el.dataset.id)),
    'delete-card': el => deleteCard(el.dataset.id),
    'toggle-flag': el => { const c = cardById(el.dataset.id); if (c) { c.flagged = !c.flagged; save(); render(); } },
    'more': () => { route.limit = (route.limit || 200) + 500; render(); },
    'import-into': el => { imp.deckId = el.dataset.id; go({ view: 'import', deckId: el.dataset.id }); },
    'import-file': () => importFile(),
    'import-help': () => importHelp(),
    'imp-del-row': el => { imp.rows = imp.rows.filter(r => r.id !== el.dataset.id); remarkDups(); renderPreview(); },
    'imp-drop-errors': () => { imp.rows = imp.rows.filter(r => !r.error); renderPreview(); },
    'imp-clear': () => { imp.text = ''; imp.rows = []; imp._parsedText = null; viewImport(); },
    'imp-commit': () => commitImport(),
    'undo-batch': el => undoBatch(el.dataset.id),
    'view-batch': el => { const b = data.batches.find(x => x.id === el.dataset.id); route._batch = b.id; showBatch(b); },
    'export-csv': el => exportCSV(el.dataset.id),
    'search-preset': el => { route.q = el.dataset.q; viewSearch(); },
    'bulk-tag': async () => {
      const ids = route._filtered || [];
      const t = await promptDialog(`Add tags to ${ids.length} card${ids.length === 1 ? '' : 's'}`, 'Tags (space separated)', '');
      const tags = parseTags(t);
      if (!tags.length) return;
      ids.forEach(id => { const c = cardById(id); if (c) c.tags = uniq(c.tags.concat(tags)); });
      save(); render(); toast('Tags added');
    },
    'bulk-reverse': async () => {
      const ids = route._filtered || [];
      if (!(await confirmDialog('Make reverse cards?', `Also test back → front for ${ids.length} card${ids.length === 1 ? '' : 's'}. Each adds a new reverse card to learn.`, 'Enable reverse', false))) return;
      ids.forEach(id => { const c = cardById(id); if (c && !c.reverse) { c.reverse = true; c.srsR = c.srsR || SRS.newSrs(); } });
      save(); render();
    },
    'tag-weak': () => { (route._filtered || []).forEach(id => { const c = cardById(id); if (c) c.tags = uniq(c.tags.concat(['weak'])); }); save(); render(); toast('Tagged as “weak”'); },
    'test-notify': () => (api.testNotify ? api.testNotify() : toast('Notifications only work in the desktop app')),
    'apply-shortcut': async () => { await save(true); await applySettings(); },
    'exit-study': () => go({ view: 'home' }),
    'reveal': () => reveal(),
    'grade': el => grade(+el.dataset.g),
    'study-flag': () => { const c = session && session.current && cardById(session.current.cardId); if (c) { c.flagged = !c.flagged; save(); viewStudy(); toast(c.flagged ? 'Flagged as confusing — find it later with is:flagged' : 'Flag removed'); } },
    'study-edit': () => { const c = session && session.current && cardById(session.current.cardId); if (c) cardDialog(c); },
    'study-undo': () => undoGrade()
  };

  function showBatch(b) {
    route.q = '';
    const cards = data.cards.filter(c => c.batchId === b.id);
    route._filtered = cards.map(c => c.id);
    modal(`<div class="modal-head">${esc(b.label)}</div><div class="modal-body"><div class="small muted" style="margin-bottom:8px">${esc(new Date(b.createdAt).toLocaleString())} · ${cards.length} card${cards.length === 1 ? '' : 's'} remaining</div>
      <div style="max-height:55vh;overflow:auto"><table class="list"><tbody>${cards.map(c => `<tr><td><div class="cell-clip">${esc(Fmt.plain(c.front))}</div></td><td><div class="cell-clip muted">${esc(Fmt.plain(c.back))}</div></td></tr>`).join('')}</tbody></table></div></div>
      <div class="modal-foot"><button class="btn danger" data-m="undo">Undo this import</button><div class="spacer"></div><button class="btn primary" data-m="ok">Close</button></div>`, { wide: true })
      .then(r => { if (r === 'undo') undoBatch(b.id); });
  }

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    // inner buttons inside clickable rows shouldn't trigger the row
    e.stopPropagation();
    const fn = actions[el.dataset.act];
    if (fn) { e.preventDefault(); fn(el, e); }
  });

  document.addEventListener('keydown', e => {
    if ($('#modal-root').children.length) return;
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
    if (route.view === 'study' && session) {
      if (e.key === 'Escape') { e.preventDefault(); return go({ view: 'home' }); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); return undoGrade(); }
      if (typing) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!session.revealed) reveal(); return; }
      if (session.revealed && /^[1-4]$/.test(e.key)) { e.preventDefault(); return grade(+e.key); }
      const k = e.key.toLowerCase();
      if (k === 'e') { e.preventDefault(); return actions['study-edit'](); }
      if (k === 'f') { e.preventDefault(); return actions['study-flag'](); }
      if (k === 't' && session.current) { e.preventDefault(); data.settings.typeAnswer = !data.settings.typeAnswer; save(); return viewStudy(); }
      if (k === 'u') { e.preventDefault(); return undoGrade(); }
      return;
    }
    if (typing) return;
    if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) { e.preventDefault(); const s = $('#card-search') || $('#g-search'); if (s) s.focus(); else go({ view: 'search' }); }
  });

  /* ====================================================================== */
  /* Utils                                                                  */
  /* ====================================================================== */
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  let toastTimer;
  function toast(msg, action) {
    const el = $('#toast');
    el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
    if (action) el.querySelector('button').onclick = () => { el.classList.remove('show'); action.fn(); };
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), action ? 7000 : 3000);
  }

  function browserApi() {
    // Fallback so the UI can be opened in a normal browser for testing.
    const KEY = 'recall-data';
    return {
      load: async () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch (_) { return null; } },
      save: async d => { localStorage.setItem(KEY, JSON.stringify(d)); return true; },
      applySettings: async () => ({ ok: true, accel: data && data.settings.shortcut }),
      info: async () => ({ dataFile: 'browser localStorage' }),
      openLink: async url => { if (!/^https?:\/\//i.test(url)) return false; window.open(url, '_blank', 'noopener'); return true; },
      openCSV: () => new Promise(res => {
        const i = document.createElement('input'); i.type = 'file'; i.accept = '.csv,.tsv,.txt';
        i.onchange = () => { const f = i.files[0]; if (!f) return res(null); f.text().then(text => res({ name: f.name, text })); };
        i.click();
      }),
      saveCSV: async (name, text) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv' })); a.download = name + '.csv'; a.click();
        return name + '.csv';
      },
      onNavigate: () => {}
    };
  }

  /* ====================================================================== */
  /* Boot                                                                   */
  /* ====================================================================== */
  async function boot() {
    const loaded = await api.load();
    data = migrate(loaded);
    if (!loaded) { sampleDeck(data); save(true); }
    applyTheme();
    matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);
    api.onNavigate(where => { if (where === 'review') studyAll(); });
    applySettings();
    if (location.hash === '#review' && due(null).total) studyAll(); else render();
    // refresh due counts every minute (learning cards become due, day rolls over)
    setInterval(() => { if (route.view === 'home' && !$('#modal-root').children.length) render(); }, 60000);
  }
  boot();
})();
