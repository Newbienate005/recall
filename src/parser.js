/* Paste-import parser. Works in the browser (window.Parser) and in Node (module.exports). */
(function (root) {
  'use strict';

  const HEADER_WORDS = /^(front|back|question|answer|term|definition|q|a|prompt|response|tags?)$/i;

  function cleanCell(s) {
    if (s == null) return '';
    return String(s)
      .replace(/\\\|/g, '|')          // escaped pipes
      .replace(/<br\s*\/?>/gi, '\n')   // NotebookLM / HTML line breaks
      .replace(/\\n/g, '\n')           // literal \n
      .replace(/\u00a0/g, ' ')
      .trim();
  }

  function splitTags(s) {
    return cleanCell(s).split(/[\s,;]+/).map(t => t.replace(/^#/, '').trim()).filter(Boolean);
  }

  function makeCard(front, back, tags, line, raw) {
    return { front: cleanCell(front), back: cleanCell(back), tags: tags ? splitTags(tags) : [], line, raw, error: null };
  }

  function makeError(raw, line, msg) {
    return { front: '', back: '', tags: [], line, raw, error: msg };
  }

  function looksLikeHeader(cells) {
    const a = (cells[0] || '').trim(), b = (cells[1] || '').trim();
    return HEADER_WORDS.test(a) && HEADER_WORDS.test(b);
  }

  /* ---------- CSV (RFC 4180-ish, supports quoted newlines) ---------- */
  function parseCSVRows(text, delim) {
    delim = delim || ',';
    const rows = [];
    let row = [], field = '', i = 0, inQuotes = false, line = 1, rowLine = 1;
    while (i < text.length) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        if (c === '\n') line++;
        field += c; i++; continue;
      }
      if (c === '"' && field.trim() === '') { field = ''; inQuotes = true; i++; continue; }
      if (c === delim) { row.push(field); field = ''; i++; continue; }
      if (c === '\r') { i++; continue; }
      if (c === '\n') {
        row.push(field); rows.push({ cells: row, line: rowLine, raw: null });
        row = []; field = ''; i++; line++; rowLine = line; continue;
      }
      field += c; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push({ cells: row, line: rowLine }); }
    return rows;
  }

  function parseDelimited(text, delim) {
    const lines = text.split(/\r?\n/);
    const rows = parseCSVRows(text, delim);
    const out = [];
    rows.forEach((r, idx) => {
      const raw = lines[r.line - 1] != null ? lines[r.line - 1] : r.cells.join(delim);
      const cells = r.cells;
      if (cells.every(c => c.trim() === '')) return;
      if (idx === 0 && looksLikeHeader(cells)) return;
      if (cells.length < 2 || !cells[0].trim() || !cells[1].trim()) {
        out.push(makeError(raw, r.line, cells.length < 2 ? 'No separator found' : 'Front or back is empty'));
        return;
      }
      out.push(makeCard(cells[0], cells[1], cells[2], r.line, raw));
    });
    return out;
  }

  /* ---------- question | answer ---------- */
  function splitPipe(line) {
    // Split on the first unescaped " | " (spaced) — keeps commands like "show run | inc x" in answers intact
    // when the question itself has no pipe. Falls back to the first bare unescaped "|".
    const placeholder = '\u0000';
    const s = line.replace(/\\\|/g, placeholder);
    let idx = s.indexOf(' | ');
    let sepLen = 3;
    if (idx === -1) { idx = s.indexOf('|'); sepLen = 1; }
    if (idx === -1) return null;
    const restore = x => x.split(placeholder).join('\\|');
    const front = restore(s.slice(0, idx));
    let rest = s.slice(idx + sepLen);
    // optional third field: tags, only if separated by " || " to avoid stealing pipes from answers
    let tags = '';
    const tIdx = rest.lastIndexOf(' || ');
    if (tIdx !== -1) { tags = rest.slice(tIdx + 4); rest = rest.slice(0, tIdx); }
    return [front, restore(rest), restore(tags)];
  }

  function parsePipe(text) {
    const out = [];
    text.split(/\r?\n/).forEach((raw, i) => {
      if (!raw.trim()) return;
      const parts = splitPipe(raw);
      if (!parts) { out.push(makeError(raw, i + 1, 'No " | " separator found')); return; }
      if (out.length === 0 && looksLikeHeader(parts)) return;
      if (!parts[0].trim() || !parts[1].trim()) { out.push(makeError(raw, i + 1, 'Front or back is empty')); return; }
      out.push(makeCard(parts[0], parts[1], parts[2], i + 1, raw));
    });
    return out;
  }

  /* ---------- Markdown table (NotebookLM often answers with these) ---------- */
  function splitMdRow(line) {
    const s = line.trim().replace(/\\\|/g, '\u0000').replace(/^\|/, '').replace(/\|$/, '');
    return s.split('|').map(c => c.split('\u0000').join('|').trim());
  }
  function parseMarkdownTable(text) {
    const out = [];
    let first = true;
    text.split(/\r?\n/).forEach((raw, i) => {
      const t = raw.trim();
      if (!t) return;
      if (/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(t)) return; // separator row
      const cells = splitMdRow(t);
      if (first) { first = false; if (looksLikeHeader(cells)) return; }
      if (cells.length < 2 || !cells[0] || !cells[1]) { out.push(makeError(raw, i + 1, 'Row needs two filled columns')); return; }
      // strip a leading "#" / number column if present (e.g. | 1 | Q | A |)
      if (cells.length >= 3 && /^\d+\.?$/.test(cells[0])) cells.shift();
      out.push(makeCard(cells[0], cells[1], cells[2], i + 1, raw));
    });
    return out;
  }

  /* ---------- Labelled blocks: Q:/A: and Front:/Back: ---------- */
  function parseBlocks(text, frontRe, backRe, tagRe) {
    const lines = text.split(/\r?\n/);
    const out = [];
    let cur = null, field = null, stray = [];
    const flushStray = () => {
      stray.forEach(s => out.push(makeError(s.raw, s.line, 'Text outside a question/answer block')));
      stray = [];
    };
    const finish = () => {
      if (!cur) return;
      const raw = cur.rawLines.join('\n');
      if (!cur.front.trim() || !cur.back.trim()) out.push(makeError(raw, cur.line, cur.front.trim() ? 'Missing answer' : 'Missing question'));
      else out.push(makeCard(cur.front, cur.back, cur.tags, cur.line, raw));
      cur = null; field = null;
    };
    lines.forEach((raw, i) => {
      const lineNo = i + 1;
      // strip markdown decoration NotebookLM adds: "**Q:**", "1. Q:", "- Q:", "### Q1:"
      const norm = raw.replace(/^\s*(?:#{1,6}\s*|[-*•]\s+|\d+[.)]\s+)?/, '').replace(/\*\*|__/g, '');
      let m;
      if ((m = norm.match(frontRe))) {
        finish(); flushStray();
        cur = { front: m[1] || '', back: '', tags: '', line: lineNo, rawLines: [raw] };
        field = 'front';
      } else if ((m = norm.match(backRe))) {
        if (!cur) { out.push(makeError(raw, lineNo, 'Answer without a question')); field = null; return; }
        if (field === 'back') { cur.back += '\n' + (m[1] || ''); }
        else { cur.back = m[1] || ''; }
        field = 'back'; cur.rawLines.push(raw);
      } else if (tagRe && (m = norm.match(tagRe)) && cur) {
        cur.tags = m[1]; cur.rawLines.push(raw);
      } else if (!raw.trim()) {
        if (cur && field === 'back' && cur.back.trim()) {
          // blank line ends an answer unless inside a code fence
          const fences = (cur.back.match(/```/g) || []).length;
          if (fences % 2 === 0) finish(); else cur.back += '\n';
        } else if (cur && field) { cur[field] += '\n'; }
      } else if (cur && field) {
        cur[field] += (cur[field] ? '\n' : '') + raw;
        cur.rawLines.push(raw);
      } else {
        stray.push({ raw, line: lineNo });
      }
    });
    finish(); flushStray();
    return out;
  }

  const QA_FRONT = /^\s*(?:Q|Question)\s*\d*\s*[:.)\-]\s*(.*)$/i;
  const QA_BACK = /^\s*(?:A|Answer|Ans)\s*\d*\s*[:.)\-]\s*(.*)$/i;
  const FB_FRONT = /^\s*Front\s*:\s*(.*)$/i;
  const FB_BACK = /^\s*Back\s*:\s*(.*)$/i;
  const TAG_LINE = /^\s*Tags?\s*:\s*(.*)$/i;

  /* ---------- Detection ---------- */
  function detectFormat(text) {
    const lines = text.split(/\r?\n/).filter(l => l.trim());
    if (!lines.length) return 'empty';
    const strip = l => l.replace(/^\s*(?:#{1,6}\s*|[-*•]\s+|\d+[.)]\s+)?/, '').replace(/\*\*|__/g, '');
    const count = re => lines.filter(l => re.test(strip(l))).length;
    const fb = Math.min(count(FB_FRONT), count(FB_BACK));
    const qa = Math.min(count(/^\s*(?:Q|Question)\s*\d*\s*[:.)]/i), count(/^\s*(?:A|Answer|Ans)\s*\d*\s*[:.)]/i));
    if (fb > 0 && fb >= qa) return 'frontback';
    if (qa > 0) return 'qa';
    const md = lines.filter(l => /^\s*\|.*\|\s*$/.test(l)).length;
    if (md / lines.length >= 0.6) return 'markdown';
    const tabs = lines.filter(l => l.includes('\t')).length;
    const pipes = lines.filter(l => l.includes('|')).length;
    const commas = lines.filter(l => l.includes(',')).length;
    if (tabs / lines.length >= 0.5) return 'tab';
    if (pipes / lines.length >= 0.5 && pipes >= commas * 0.5) return 'pipe';
    if (commas / lines.length >= 0.5) return 'csv';
    if (pipes > 0) return 'pipe';
    return 'unknown';
  }

  const FORMAT_LABELS = {
    pipe: 'question | answer', tab: 'Tab-separated (table / spreadsheet)', qa: 'Q: / A: blocks',
    frontback: 'Front: / Back: blocks', csv: 'CSV (front,back)', markdown: 'Markdown table',
    unknown: 'Unrecognised', empty: '—'
  };

  function parse(text, format) {
    text = String(text || '').replace(/^\uFEFF/, '');
    const fmt = !format || format === 'auto' ? detectFormat(text) : format;
    let cards;
    switch (fmt) {
      case 'pipe': cards = parsePipe(text); break;
      case 'tab': cards = parseDelimited(text, '\t'); break;
      case 'csv': cards = parseDelimited(text, text.split(/\r?\n/)[0].includes(';') && !text.split(/\r?\n/)[0].includes(',') ? ';' : ','); break;
      case 'qa': cards = parseBlocks(text, QA_FRONT, QA_BACK, TAG_LINE); break;
      case 'frontback': cards = parseBlocks(text, FB_FRONT, FB_BACK, TAG_LINE); break;
      case 'markdown': cards = parseMarkdownTable(text); break;
      case 'empty': cards = []; break;
      default:
        cards = text.split(/\r?\n/).map((raw, i) => raw.trim() ? makeError(raw, i + 1, 'Could not detect a format') : null).filter(Boolean);
    }
    return { format: fmt, label: FORMAT_LABELS[fmt] || fmt, cards };
  }

  /* ---------- Duplicate detection ---------- */
  function normKey(s) {
    return String(s || '').toLowerCase().replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').replace(/[.?!:;,]+$/, '').trim();
  }

  /** Marks each preview row: dup = 'exact' (same front+back in deck), 'paste' (repeated in this paste), 'front' (same question, different answer). */
  function markDuplicates(rows, existingCards) {
    const exact = new Set(), fronts = new Set();
    (existingCards || []).forEach(c => { exact.add(normKey(c.front) + '\u0001' + normKey(c.back)); fronts.add(normKey(c.front)); });
    const seen = new Set();
    rows.forEach(r => {
      r.dup = null;
      if (r.error) return;
      const k = normKey(r.front) + '\u0001' + normKey(r.back);
      if (exact.has(k)) r.dup = 'exact';
      else if (seen.has(k)) r.dup = 'paste';
      else if (fronts.has(normKey(r.front))) r.dup = 'front';
      seen.add(k);
    });
    return rows;
  }

  /* ---------- CSV export ---------- */
  function csvEscape(s) {
    s = String(s == null ? '' : s);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCSV(cards, withTags) {
    const head = withTags ? 'front,back,tags' : 'front,back';
    return [head].concat(cards.map(c => [c.front, c.back].concat(withTags ? [(c.tags || []).join(' ')] : []).map(csvEscape).join(','))).join('\r\n') + '\r\n';
  }

  const api = { parse, detectFormat, markDuplicates, normKey, toCSV, parseCSVRows, FORMAT_LABELS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Parser = api;
})(typeof window !== 'undefined' ? window : globalThis);
