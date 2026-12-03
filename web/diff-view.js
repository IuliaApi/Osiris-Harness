// Pure DOM unified/split diff engine and lightweight syntax highlighter (no innerHTML).

const KEYWORDS = {
  js: new Set(['async','await','break','case','catch','class','const','continue','default','delete','do','else','export','extends','false','finally','for','from','function','if','import','in','instanceof','let','new','null','of','return','static','super','switch','this','throw','true','try','typeof','undefined','var','void','while','yield','type','interface','enum','implements','private','protected','public','readonly']),
  php: new Set(['abstract','and','array','as','break','callable','case','catch','class','clone','const','continue','declare','default','do','echo','else','elseif','empty','enum','extends','false','final','finally','fn','for','foreach','function','global','if','implements','include','include_once','instanceof','interface','isset','list','match','namespace','new','null','or','private','protected','public','readonly','require','require_once','return','static','switch','throw','trait','true','try','unset','use','var','while','yield','string','int','float','bool','void','mixed','never','self','parent']),
  py: new Set(['and','as','assert','async','await','break','class','continue','def','del','elif','else','except','False','finally','for','from','global','if','import','in','is','lambda','None','nonlocal','not','or','pass','raise','return','True','try','while','with','yield']),
  go: new Set(['break','case','chan','const','continue','default','defer','else','fallthrough','for','func','go','goto','if','import','interface','map','package','range','return','select','struct','switch','type','var','true','false','nil']),
  rs: new Set(['as','async','await','break','const','continue','crate','else','enum','extern','false','fn','for','if','impl','in','let','loop','match','mod','move','mut','pub','ref','return','self','Self','static','struct','super','trait','true','type','unsafe','use','where','while']),
  sql: new Set(['SELECT','FROM','WHERE','INSERT','INTO','VALUES','UPDATE','SET','DELETE','CREATE','TABLE','ALTER','DROP','INDEX','JOIN','LEFT','RIGHT','INNER','OUTER','ON','AND','OR','NOT','NULL','IS','IN','AS','ORDER','BY','GROUP','LIMIT','OFFSET','BEGIN','COMMIT','ROLLBACK','PRIMARY','KEY','REFERENCES','CHECK','DEFAULT','UNIQUE','EXISTS','RETURNING','CONFLICT','DO','NOTHING','CASE','WHEN','THEN','ELSE','END','select','from','where','insert','into','values','update','set','delete','create','table','alter','drop','join','left','on','and','or','not','null','as','order','by','limit','begin','commit','returning']),
  sh: new Set(['if','then','else','elif','fi','for','in','do','done','while','case','esac','function','local','export','return','exit','true','false']),
};

export function languageFromPath(path = '') {
  const lower = String(path).toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
  if (['js','mjs','cjs','jsx','ts','tsx'].includes(ext)) return 'js';
  if (ext === 'php') return 'php';
  if (ext === 'py') return 'py';
  if (ext === 'go') return 'go';
  if (ext === 'rs') return 'rs';
  if (ext === 'sql') return 'sql';
  if (['sh','bash','zsh','ps1'].includes(ext)) return 'sh';
  if (['json','yaml','yml'].includes(ext)) return 'data';
  if (['css','scss'].includes(ext)) return 'css';
  if (['html','xml','svg'].includes(ext)) return 'markup';
  return 'plain';
}

function tokenizeLine(text, lang) {
  if (!text || lang === 'plain') return [{type: '', text}];
  const tokens = [];
  const kw = KEYWORDS[lang];
  let i = 0;
  const n = text.length;
  const push = (type, slice) => {
    if (!slice) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === type) prev.text += slice;
    else tokens.push({type, text: slice});
  };
  while (i < n) {
    const ch = text[i], next = text[i + 1];
    // Line comments
    if ((ch === '/' && next === '/' && ['js','php','go','rs','css'].includes(lang))
      || (ch === '#' && ['py','php','sh','data'].includes(lang))
      || (ch === '-' && next === '-' && lang === 'sql')) {
      push('tok-com', text.slice(i));
      break;
    }
    // Block comment fragment on one line
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      push('tok-com', text.slice(i, stop));
      i = stop;
      continue;
    }
    // Strings
    if (ch === '"' || ch === "'" || (ch === '`' && lang === 'js')) {
      let j = i + 1;
      while (j < n && text[j] !== ch) {
        if (text[j] === '\\' && j + 1 < n) j += 2;
        else j++;
      }
      const stop = j < n ? j + 1 : n;
      push('tok-str', text.slice(i, stop));
      i = stop;
      continue;
    }
    // HTML/XML tag names
    if (lang === 'markup' && ch === '<') {
      const m = /^<\/?[A-Za-z][A-Za-z0-9:_-]*/.exec(text.slice(i));
      if (m) { push('tok-tag', m[0]); i += m[0].length; continue; }
    }
    // PHP variables
    if (lang === 'php' && ch === '$' && /[A-Za-z_]/.test(next || '')) {
      let j = i + 2;
      while (j < n && /[A-Za-z0-9_]/.test(text[j])) j++;
      push('tok-var', text.slice(i, j));
      i = j;
      continue;
    }
    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(text[i - 1]))) {
      const m = /^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)/.exec(text.slice(i));
      if (m) { push('tok-num', m[0]); i += m[0].length; continue; }
    }
    // Identifiers / keywords
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_-]/.test(text[j]) && (lang === 'css' || text[j] !== '-')) j++;
      const word = text.slice(i, j);
      if (kw && kw.has(word)) push('tok-kw', word);
      else if (lang === 'data' && text[j] === ':') push('tok-prop', word);
      else if (lang === 'css' && text[j] === ':') push('tok-prop', word);
      else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) push('tok-type', word);
      else if (text[j] === '(') push('tok-fn', word);
      else push('', word);
      i = j;
      continue;
    }
    push('', ch);
    i++;
  }
  return tokens;
}

export function appendHighlightedText(container, text, lang, marks = null) {
  if (!text) return;
  if (!marks || !marks.length) {
    for (const token of tokenizeLine(text, lang)) {
      if (!token.type) container.append(document.createTextNode(token.text));
      else {
        const span = document.createElement('span');
        span.className = token.type;
        span.textContent = token.text;
        container.append(span);
      }
    }
    return;
  }
  // Overlay word-diff highlight spans safely over syntax tokens.
  const tokens = tokenizeLine(text, lang);
  let offset = 0;
  let markIdx = 0;
  for (const token of tokens) {
    let pos = 0;
    const len = token.text.length;
    while (pos < len) {
      const abs = offset + pos;
      while (markIdx < marks.length && marks[markIdx].end <= abs) markIdx++;
      const mark = marks[markIdx];
      let sliceEnd = len;
      let activeMark = null;
      if (mark && mark.start <= abs && abs < mark.end) {
        activeMark = mark;
        sliceEnd = Math.min(len, mark.end - offset);
      } else if (mark && mark.start > abs) {
        sliceEnd = Math.min(len, mark.start - offset);
      }
      const chunk = token.text.slice(pos, sliceEnd);
      if (activeMark) {
        const node = document.createElement('mark');
        node.className = activeMark.className + (token.type ? ' ' + token.type : '');
        node.textContent = chunk;
        container.append(node);
      } else if (token.type) {
        const span = document.createElement('span');
        span.className = token.type;
        span.textContent = chunk;
        container.append(span);
      } else {
        container.append(document.createTextNode(chunk));
      }
      pos = sliceEnd;
    }
    offset += len;
  }
}

function splitWords(str) {
  return str.match(/[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]/g) || [];
}

function computeWordDiff(oldText, newText) {
  if (!oldText || !newText || oldText === newText) return {oldMarks: null, newMarks: null};
  if (oldText.length > 600 || newText.length > 600) {
    let start = 0;
    const minLen = Math.min(oldText.length, newText.length);
    while (start < minLen && oldText[start] === newText[start]) start++;
    let oldEnd = oldText.length, newEnd = newText.length;
    while (oldEnd > start && newEnd > start && oldText[oldEnd - 1] === newText[newEnd - 1]) {
      oldEnd--; newEnd--;
    }
    return {
      oldMarks: oldEnd > start ? [{start, end: oldEnd, className: 'diff-word-del'}] : null,
      newMarks: newEnd > start ? [{start, end: newEnd, className: 'diff-word-add'}] : null,
    };
  }
  const a = splitWords(oldText);
  const b = splitWords(newText);
  if (a.length * b.length > 2600) {
    let p = 0;
    while (p < a.length && p < b.length && a[p] === b[p]) p++;
    let sa = a.length, sb = b.length;
    while (sa > p && sb > p && a[sa - 1] === b[sb - 1]) { sa--; sb--; }
    const startA = a.slice(0, p).join('').length;
    const endA = a.slice(0, sa).join('').length;
    const startB = b.slice(0, p).join('').length;
    const endB = b.slice(0, sb).join('').length;
    return {
      oldMarks: endA > startA ? [{start: startA, end: endA, className: 'diff-word-del'}] : null,
      newMarks: endB > startB ? [{start: startB, end: endB, className: 'diff-word-add'}] : null,
    };
  }
  const m = a.length, n = b.length;
  const dp = Array.from({length: m + 1}, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const oldMarks = [], newMarks = [];
  let i = 0, j = 0, posA = 0, posB = 0;
  const pushMark = (list, start, end, cls) => {
    if (end <= start) return;
    const prev = list[list.length - 1];
    if (prev && prev.end === start) prev.end = end;
    else list.push({start, end, className: cls});
  };
  while (i < m || j < n) {
    if (i < m && j < n && a[i] === b[j]) {
      posA += a[i].length; posB += b[j].length; i++; j++;
    } else if (j < n && (i === m || dp[i][j + 1] >= dp[i + 1][j])) {
      pushMark(newMarks, posB, posB + b[j].length, 'diff-word-add');
      posB += b[j].length; j++;
    } else {
      pushMark(oldMarks, posA, posA + a[i].length, 'diff-word-del');
      posA += a[i].length; i++;
    }
  }
  return {oldMarks, newMarks};
}

export function parseUnifiedDiff(patch) {
  const hunks = [];
  let current = null;
  let oldLine = 0, newLine = 0;
  for (const raw of String(patch || '').split('\n')) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(raw);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
      current = {
        range: `@@ -${header[1]}${header[2] !== undefined ? ',' + header[2] : ''} +${header[3]}${header[4] !== undefined ? ',' + header[4] : ''} @@`,
        context: header[5].trim(),
        rows: [],
      };
      hunks.push(current);
      continue;
    }
    if (!current) {
      current = {range: '', context: '', rows: []};
      hunks.push(current);
    }
    if (raw.startsWith('+')) {
      current.rows.push({type: 'add', oldLine: null, newLine: newLine++, text: raw.slice(1)});
    } else if (raw.startsWith('-')) {
      current.rows.push({type: 'del', oldLine: oldLine++, newLine: null, text: raw.slice(1)});
    } else if (raw.startsWith('\\')) {
      current.rows.push({type: 'meta', oldLine: null, newLine: null, text: raw});
    } else {
      current.rows.push({type: 'ctx', oldLine: oldLine++, newLine: newLine++, text: raw.startsWith(' ') ? raw.slice(1) : raw});
    }
  }
  // Annotate paired deletion/addition blocks with word-level marks.
  for (const hunk of hunks) {
    let i = 0;
    while (i < hunk.rows.length) {
      if (hunk.rows[i].type !== 'del') { i++; continue; }
      const delStart = i;
      while (i < hunk.rows.length && hunk.rows[i].type === 'del') i++;
      const addStart = i;
      while (i < hunk.rows.length && hunk.rows[i].type === 'add') i++;
      const delCount = addStart - delStart;
      const addCount = i - addStart;
      const pairs = Math.min(delCount, addCount);
      if (pairs > 0 && pairs <= 12) {
        for (let k = 0; k < pairs; k++) {
          const delRow = hunk.rows[delStart + k];
          const addRow = hunk.rows[addStart + k];
          const {oldMarks, newMarks} = computeWordDiff(delRow.text, addRow.text);
          delRow.marks = oldMarks;
          addRow.marks = newMarks;
        }
      }
    }
  }
  return hunks;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function diffStatBlocks(additions, deletions) {
  const total = additions + deletions;
  const wrap = el('span', 'diff-stat-bars');
  wrap.setAttribute('aria-hidden', 'true');
  const slots = 5;
  let addBlocks = 0, delBlocks = 0;
  if (total > 0) {
    addBlocks = additions > 0 ? Math.max(1, Math.round((additions / total) * slots)) : 0;
    delBlocks = deletions > 0 ? Math.max(1, Math.round((deletions / total) * slots)) : 0;
    while (addBlocks + delBlocks > slots) {
      if (addBlocks >= delBlocks && addBlocks > 1) addBlocks--;
      else if (delBlocks > 1) delBlocks--;
      else break;
    }
  }
  for (let i = 0; i < slots; i++) {
    const cls = i < addBlocks ? 'is-add' : i < addBlocks + delBlocks ? 'is-del' : 'is-empty';
    wrap.append(el('i', cls));
  }
  return wrap;
}

export function renderDiffView(file, {mode = 'unified'} = {}) {
  const scroller = el('div', 'diff-scroll');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', 'Diff for ' + file.path);

  const lang = languageFromPath(file.path);
  const hunks = parseUnifiedDiff(file.patch);
  const table = el('table', `diff-table diff-${mode}`);
  const tbody = document.createElement('tbody');

  if (mode === 'split') {
    for (const hunk of hunks) {
      if (hunk.range) {
        const tr = el('tr', 'diff-hunk-row');
        const gutter = el('td', 'diff-gutter diff-hunk-gutter', '⋯');
        const td = el('td', 'diff-hunk-cell');
        td.colSpan = 5;
        td.append(el('span', 'diff-hunk-range', hunk.range));
        if (hunk.context) td.append(el('span', 'diff-hunk-ctx', hunk.context));
        tr.append(gutter, td);
        tbody.append(tr);
      }
      let i = 0;
      while (i < hunk.rows.length) {
        const row = hunk.rows[i];
        if (row.type === 'ctx' || row.type === 'meta') {
          const tr = el('tr', row.type === 'meta' ? 'diff-meta-row' : 'diff-ctx-row');
          tr.append(el('td', 'diff-ln', row.oldLine ?? ''), el('td', 'diff-sign', ' '));
          const left = el('td', 'diff-code');
          appendHighlightedText(left, row.text, lang);
          tr.append(left, el('td', 'diff-ln diff-split-mid', row.newLine ?? ''), el('td', 'diff-sign', ' '));
          const right = el('td', 'diff-code');
          appendHighlightedText(right, row.text, lang);
          tr.append(right);
          tbody.append(tr);
          i++;
          continue;
        }
        const dels = [], adds = [];
        while (i < hunk.rows.length && hunk.rows[i].type === 'del') dels.push(hunk.rows[i++]);
        while (i < hunk.rows.length && hunk.rows[i].type === 'add') adds.push(hunk.rows[i++]);
        const count = Math.max(dels.length, adds.length);
        for (let k = 0; k < count; k++) {
          const d = dels[k], a = adds[k];
          const tr = el('tr', 'diff-split-pair');
          if (d) {
            tr.append(el('td', 'diff-ln is-del', d.oldLine), el('td', 'diff-sign is-del', '−'));
            const cell = el('td', 'diff-code is-del');
            appendHighlightedText(cell, d.text, lang, d.marks);
            tr.append(cell);
          } else {
            tr.append(el('td', 'diff-ln is-blank', ''), el('td', 'diff-sign is-blank', ''), el('td', 'diff-code is-blank', ''));
          }
          if (a) {
            tr.append(el('td', 'diff-ln diff-split-mid is-add', a.newLine), el('td', 'diff-sign is-add', '+'));
            const cell = el('td', 'diff-code is-add');
            appendHighlightedText(cell, a.text, lang, a.marks);
            tr.append(cell);
          } else {
            tr.append(el('td', 'diff-ln diff-split-mid is-blank', ''), el('td', 'diff-sign is-blank', ''), el('td', 'diff-code is-blank', ''));
          }
          tbody.append(tr);
        }
      }
    }
  } else {
    for (const hunk of hunks) {
      if (hunk.range) {
        const tr = el('tr', 'diff-hunk-row');
        const g1 = el('td', 'diff-gutter diff-hunk-gutter', '⋯');
        g1.colSpan = 2;
        const td = el('td', 'diff-hunk-cell');
        td.colSpan = 2;
        td.append(el('span', 'diff-hunk-range', hunk.range));
        if (hunk.context) td.append(el('span', 'diff-hunk-ctx', hunk.context));
        tr.append(g1, td);
        tbody.append(tr);
      }
      for (const row of hunk.rows) {
        const cls = row.type === 'add' ? 'is-add' : row.type === 'del' ? 'is-del' : row.type === 'meta' ? 'diff-meta-row' : 'diff-ctx-row';
        const tr = el('tr', cls);
        const sign = row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' ';
        tr.append(
          el('td', 'diff-ln', row.oldLine ?? ''),
          el('td', 'diff-ln', row.newLine ?? ''),
          el('td', 'diff-sign', sign)
        );
        const code = el('td', 'diff-code');
        appendHighlightedText(code, row.text, lang, row.marks);
        tr.append(code);
        tbody.append(tr);
      }
    }
  }

  table.append(tbody);
  scroller.append(table);
  return scroller;
}

export function renderCodeViewer(content, path) {
  const scroller = el('div', 'diff-scroll code-viewer-scroll');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', 'File ' + path);
  const lang = languageFromPath(path);
  const table = el('table', 'diff-table code-viewer-table');
  const tbody = document.createElement('tbody');
  const lines = String(content).replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  lines.forEach((line, index) => {
    const tr = document.createElement('tr');
    tr.append(el('td', 'diff-ln', index + 1));
    const cell = el('td', 'diff-code');
    appendHighlightedText(cell, line, lang);
    tr.append(cell);
    tbody.append(tr);
  });
  table.append(tbody);
  scroller.append(table);
  return scroller;
}
