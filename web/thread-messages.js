import { appendHighlightedText } from './diff-view.js';
import { copyText, toolLine } from './terminal-prompt.js';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, action) {
  const node = element('button', 'btn-os', label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

// Only fences are interpreted at block level; prose stays strictly text-based (no raw HTML).
function* messageParts(text) {
  const markers = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r\n?|\n|$)/gm;
  let fence = null;
  let start = 0;
  for (const match of text.matchAll(markers)) {
    const [, marker, info] = match;
    if (!fence) {
      if (marker[0] === '`' && info.includes('`')) continue;
      if (match.index > start) yield {text: text.slice(start, match.index)};
      fence = {marker, language: info.trim().split(/\s+/, 1)[0]};
    } else {
      if (marker[0] !== fence.marker[0] || marker.length < fence.marker.length || info.trim()) continue;
      yield {language: fence.language, text: text.slice(start, match.index)};
      fence = null;
    }
    start = match.index + match[0].length;
  }
  if (fence) yield {language: fence.language, text: text.slice(start)};
  else if (start < text.length) yield {text: text.slice(start)};
}

function normalizeFenceLang(lang = '') {
  const l = String(lang).toLowerCase();
  if (['js','javascript','ts','typescript','jsx','tsx'].includes(l)) return 'js';
  if (l === 'php') return 'php';
  if (['py','python'].includes(l)) return 'py';
  if (l === 'go') return 'go';
  if (['rs','rust'].includes(l)) return 'rs';
  if (l === 'sql') return 'sql';
  if (['sh','bash','shell','zsh','powershell','ps1'].includes(l)) return 'sh';
  if (['json','yaml','yml'].includes(l)) return 'data';
  if (['css','scss'].includes(l)) return 'css';
  if (['html','xml','svg'].includes(l)) return 'markup';
  return 'plain';
}

function appendInline(parent, text) {
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*)/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > last) parent.append(document.createTextNode(text.slice(last, m.index)));
    const tok = m[0];
    if (tok.startsWith('`')) {
      parent.append(element('code', 'inline-code', tok.slice(1, -1)));
    } else if (tok.startsWith('**')) {
      parent.append(element('strong', '', tok.slice(2, -2)));
    } else {
      parent.append(element('em', '', tok.slice(1, -1)));
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
}

function renderProse(text) {
  const container = element('div', 'message-text md-prose');
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let paragraph = [];

  function flushParagraph() {
    if (!paragraph.length) return;
    const p = document.createElement('p');
    paragraph.forEach((line, idx) => {
      if (idx > 0) p.append(document.createElement('br'));
      appendInline(p, line);
    });
    container.append(p);
    paragraph = [];
  }

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      flushParagraph();
      i++;
      continue;
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flushParagraph();
      const level = Math.min(heading[1].length + 2, 6);
      const h = document.createElement(`h${level}`);
      h.className = 'md-heading';
      appendInline(h, heading[2].trim());
      container.append(h);
      i++;
      continue;
    }
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {
      flushParagraph();
      container.append(element('hr', 'md-rule'));
      i++;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      flushParagraph();
      const quote = element('blockquote', 'md-quote');
      const qLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      qLines.forEach((q, idx) => {
        if (idx > 0) quote.append(document.createElement('br'));
        appendInline(quote, q);
      });
      container.append(quote);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      flushParagraph();
      const ul = element('ul', 'md-list');
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const li = document.createElement('li');
        appendInline(li, lines[i].replace(/^\s*[-*]\s+/, ''));
        ul.append(li);
        i++;
      }
      container.append(ul);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      flushParagraph();
      const ol = element('ol', 'md-list');
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const li = document.createElement('li');
        appendInline(li, lines[i].replace(/^\s*\d+\.\s+/, ''));
        ol.append(li);
        i++;
      }
      container.append(ol);
      continue;
    }
    paragraph.push(line);
    i++;
  }
  flushParagraph();
  return container;
}

export function createMessageRenderer({notify}) {
  function copyButton(label, content, feedback) {
    const copy = button(label, async () => {
      try { await copyText(content); if (copy.isConnected) notify(feedback); }
      catch (error) { if (copy.isConnected) notify(error.message); }
    });
    return copy;
  }
  function codeBlock(language, content) {
    const block = element('section', 'thread-code');
    const bar = element('div', 'thread-code-bar');
    bar.append(element('span', 'thread-code-lang', language || 'Code'), copyButton('Copy code', content, 'Code copied.'));
    const pre = element('pre');
    const code = document.createElement('code');
    const lang = normalizeFenceLang(language);
    if (lang === 'plain') {
      code.textContent = content;
    } else {
      const lines = content.split('\n');
      lines.forEach((line, idx) => {
        if (idx > 0) code.append(document.createTextNode('\n'));
        appendHighlightedText(code, line, lang);
      });
    }
    pre.append(code);
    block.append(bar, pre);
    return block;
  }

  function messageNode(message) {
    const user = message.role === 'user';
    const block = element('article', `message ${user ? 'user' : message.role === 'tool' ? 'terminal-tool' : 'assistant'}`);
    if (message.agentEvents?.length) {
      const group = element('div', 'tool-group');
      group.append(...message.agentEvents.map(toolLine));
      block.append(group);
    }
    const label = element('div', 'message-label', user ? 'You' : message.role === 'assistant' ? (message.model || 'Assistant') : message.role);
    if (message.role === 'assistant') {
      const copy = copyButton('Copy reply', message.content, 'Model reply copied.');
      copy.className = 'subtle-link message-copy';
      label.append(copy);
    }
    block.append(label);
    for (const part of messageParts(message.content)) {
      if (part.language !== undefined) {
        block.append(codeBlock(part.language, part.text));
      } else if (user) {
        block.append(element('div', 'message-text', part.text));
      } else {
        block.append(renderProse(part.text));
      }
    }
    return block;
  }

  return {messageNode};
}
