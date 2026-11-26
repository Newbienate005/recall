/* Minimal, safe card formatting: **bold**, *italic*, `code`, ```code blocks```, | tables |, line breaks.
   All input is HTML-escaped first, so pasted content can never inject markup or scripts. */
(function (root) {
  'use strict';

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function inline(s) {
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
    s = esc(s)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/__(.+?)__/g, '<strong>$1</strong>')
      .replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)\*(?!\w)/g, '$1<em>$2</em>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => '<code>' + esc(codes[+i]) + '</code>');
  }

  function isTableRow(l) { return /^\s*\|.*\|\s*$/.test(l); }
  function isSep(l) { return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l); }
  function cells(l) {
    return l.trim().replace(/\\\|/g, '\u0001').replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.replace(/\u0001/g, '|').trim());
  }

  function render(src) {
    const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let para = [];
    const flush = () => { if (para.length) { out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; } };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const fence = l.match(/^\s*```\s*([\w+-]*)\s*$/);
      if (fence) {
        flush();
        const buf = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) buf.push(lines[i++]);
        out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>');
        continue;
      }
      if (isTableRow(l) && i + 1 < lines.length && (isTableRow(lines[i + 1]) || isSep(lines[i + 1]))) {
        flush();
        const rows = [];
        let header = null;
        while (i < lines.length && (isTableRow(lines[i]) || isSep(lines[i]))) {
          if (isSep(lines[i])) { if (rows.length === 1 && !header) header = rows.pop(); }
          else rows.push(cells(lines[i]));
          i++;
        }
        i--;
        let html = '<table>';
        if (header) html += '<thead><tr>' + header.map(c => '<th>' + inline(c) + '</th>').join('') + '</tr></thead>';
        html += '<tbody>' + rows.map(r => '<tr>' + r.map(c => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
        out.push(html);
        continue;
      }
      if (!l.trim()) { flush(); continue; }
      para.push(l);
    }
    flush();
    return out.join('');
  }

  function plain(src) {
    return String(src || '').replace(/```[\w+-]*\n?/g, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
  }

  const api = { render, plain, esc };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Fmt = api;
})(typeof window !== 'undefined' ? window : globalThis);
