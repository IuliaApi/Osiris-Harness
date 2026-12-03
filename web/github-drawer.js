import { diffStatBlocks, renderCodeViewer, renderDiffView } from './diff-view.js';
import { copyText } from './terminal-prompt.js';

const REASON_TEXT = {
  empty_repository: 'This repository has no commits yet.',
  upstream_disabled_for_demo: 'GitHub access is disabled for this workspace.',
  upstream_rate_limited: 'GitHub is rate limiting requests. Try again later.',
  upstream_response_too_large: 'This diff is too large to load here. Open the connection on GitHub.',
  upstream_timeout: 'GitHub took too long to respond.',
  upstream_http_404: 'GitHub could not find this public repository, branch, or pull request.',
};

const STATUS_BADGE = {
  added: ['A', 'is-added', 'Added'],
  removed: ['D', 'is-removed', 'Removed'],
  modified: ['M', 'is-modified', 'Modified'],
  renamed: ['R', 'is-renamed', 'Renamed'],
  copied: ['C', 'is-renamed', 'Copied'],
  changed: ['M', 'is-modified', 'Changed'],
  unchanged: ['·', 'is-muted', 'Unchanged'],
};

const SVG_NS = 'http://www.w3.org/2000/svg';
function icon(paths, size = 14) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

const ICONS = {
  diff: () => icon(['M4.5 3.5v9', 'M4.5 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z', 'M4.5 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z', 'M11.5 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z', 'M11.5 10.5V7a2 2 0 0 0-2-2H8']),
  refresh: () => icon(['M13.5 8a5.5 5.5 0 1 1-1.4-3.7', 'M13.5 2.5v2.8h-2.8']),
  settings: () => icon(['M2.5 4.5h11', 'M2.5 8h11', 'M2.5 11.5h11', 'M5.5 3v3', 'M10.5 6.5v3', 'M7 10v3']),
  external: () => icon(['M6.5 3.5H3.5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V9.5', 'M9.5 2.5h4v4', 'M13.5 2.5 7 9']),
  chevronDown: () => icon(['M4 6l4 4 4-4']),
  chevronRight: () => icon(['M6 4l4 4-4 4']),
  folder: () => icon(['M2 4.5a1 1 0 0 1 1-1h3.2l1.3 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.5Z']),
  file: () => icon(['M4 2.5h5.2L12.5 5.8V13a.8.8 0 0 1-.8.8H4a.8.8 0 0 1-.8-.8V3.3a.8.8 0 0 1 .8-.8Z', 'M9 2.5v3.5h3.5']),
  copy: () => icon(['M5.5 5.5h7a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z', 'M3.5 10.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v.5']),
  chat: () => icon(['M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6.5L3 14v-2.5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z']),
  expand: () => icon(['M9.5 2.5h4v4', 'M13.5 2.5 9 7', 'M6.5 13.5h-4v-4', 'M2.5 13.5 7 9']),
  close: () => icon(['M4 4l8 8', 'M12 4l-8 8']),
  unified: () => icon(['M2.5 3.5h11', 'M2.5 7h11', 'M2.5 10.5h11', 'M2.5 13.5h7']),
  split: () => icon(['M2 3h12v10H2V3Z', 'M8 3v10']),
  branch: () => icon(['M5 3.5v9', 'M5 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z', 'M5 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z', 'M11 6.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z', 'M11 6.5c0 2.5-1.5 3.5-6 3.5']),
  search: () => icon(['M7.25 12a4.75 4.75 0 1 0 0-9.5 4.75 4.75 0 0 0 0 9.5Z', 'M10.7 10.7 13.5 13.5']),
};

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function action(text, run, className = 'btn-os') {
  const button = node('button', className, text);
  button.type = 'button';
  button.addEventListener('click', run);
  return button;
}

function iconAction(svgNode, label, run, className = 'drawer-icon-btn') {
  const button = node('button', className);
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.append(svgNode);
  button.addEventListener('click', run);
  return button;
}

function githubLink(text, href, className = 'github-link') {
  const link = node('a', className, text);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function shortRepoLabel(connection) {
  if (!connection?.url) return '';
  const tail = connection.url.replace(/^https:\/\/github\.com\//i, '');
  const pr = tail.replace(/\/pull\/(\d+)$/, ' #$1');
  if (pr !== tail) return pr;
  const commit = tail.replace(/\/commit\/([a-f0-9]{7,40})$/i, (_, sha) => ` @${sha.slice(0, 7)}`);
  if (commit !== tail) return commit;
  return connection.branch ? `${tail} · ${connection.branch}` : tail;
}

function normalizeGitHubInput(raw) {
  const value = raw.trim();
  if (!value) return '';
  if (/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,100}$/i.test(value)) {
    return 'https://github.com/' + value;
  }
  return value;
}

function splitPath(fullPath) {
  const idx = fullPath.lastIndexOf('/');
  return idx === -1 ? ['', fullPath] : [fullPath.slice(0, idx + 1), fullPath.slice(idx + 1)];
}

export function createGitHubDrawer({state, follow, rel, queryLink, onLayoutChange, onAttachToChat, notify}) {
  const trigger = document.getElementById('github-open');
  const drawer = document.getElementById('github-drawer');
  const headerBar = drawer.querySelector('.github-drawer-header');
  const content = document.getElementById('github-content');
  const layout = drawer.closest('.chat-layout');
  const request = (link, body) => follow(link, body, undefined, {inlineErrors: true});
  const handleStorageKey = () => `osiris:gh-handle:${state?.userId || 'local'}`;
  const getSavedHandle = () => { try { return localStorage.getItem(handleStorageKey()) || ''; } catch { return ''; } };
  const setSavedHandle = value => { try { if (value) localStorage.setItem(handleStorageKey(), value); else localStorage.removeItem(handleStorageKey()); } catch {} };

  let thread = null;
  let revision = 0;
  let threadTicket = 0;
  let activeTab = 'changes'; // 'changes' | 'files'
  let diffMode = 'unified';  // 'unified' | 'split'
  let wideMode = false;
  let lastResource = null;   // latest /github or /github/diff response
  let lastDiff = null;       // latest /github/diff response
  let cachedRefs = null;
  let selectedPath = null;
  let fileFilter = '';
  let collapsedFiles = new Set();
  let filesCollapsedList = false;
  let currentTreePath = '';
  let currentFileView = null;
  let refMenuOpen = false;

  // Add drag-to-resize handle on the left border of the drawer.
  const resizeHandle = node('div', 'github-resize-handle');
  resizeHandle.setAttribute('aria-hidden', 'true');
  drawer.prepend(resizeHandle);
  resizeHandle.addEventListener('pointerdown', event => {
    if (window.innerWidth <= 1120) return;
    event.preventDefault();
    resizeHandle.setPointerCapture(event.pointerId);
    document.body.classList.add('is-resizing-drawer');
    const onMove = move => {
      const rect = layout.getBoundingClientRect();
      const width = Math.round(Math.min(Math.max(360, rect.right - move.clientX), rect.width * 0.72));
      layout.style.setProperty('--drawer-width', width + 'px');
      wideMode = false;
      drawer.classList.remove('is-wide');
    };
    const onUp = () => {
      document.body.classList.remove('is-resizing-drawer');
      resizeHandle.removeEventListener('pointermove', onMove);
      resizeHandle.removeEventListener('pointerup', onUp);
      resizeHandle.removeEventListener('pointercancel', onUp);
      onLayoutChange();
    };
    resizeHandle.addEventListener('pointermove', onMove);
    resizeHandle.addEventListener('pointerup', onUp);
    resizeHandle.addEventListener('pointercancel', onUp);
  });

  function updateTrigger(resource = null) {
    const conn = resource?.connection ?? null;
    const stats = resource?.changes?.stats ?? null;
    trigger.replaceChildren();
    trigger.setAttribute('aria-label', 'Changes');
    const iconSpan = node('span', 'github-trigger-icon');
    iconSpan.append(conn ? ICONS.diff() : ICONS.branch());
    trigger.classList.toggle('is-connected', Boolean(conn));
    if (conn) {
      const short = shortRepoLabel(conn);
      trigger.title = stats ? `${short} (+${stats.additions} −${stats.deletions})` : short;
      trigger.append(iconSpan, node('span', 'github-trigger-label', short));
      if (stats) {
        const pill = node('span', 'github-trigger-stats');
        pill.append(node('span', 'stat-add', `+${stats.additions}`), node('span', 'stat-del', `−${stats.deletions}`));
        trigger.append(pill);
      } else {
        const dot = node('span', 'github-connected-dot');
        dot.setAttribute('aria-hidden', 'true');
        trigger.append(dot);
      }
    } else {
      trigger.title = 'Connect GitHub to inspect diffs and repository files';
      trigger.append(iconSpan, node('span', 'github-trigger-label', 'Connect GitHub'));
    }
  }

  function close(restoreFocus = true) {
    ++revision;
    refMenuOpen = false;
    const wasOpen = !drawer.hidden;
    drawer.hidden = true;
    drawer.classList.remove('is-wide');
    wideMode = false;
    trigger.setAttribute('aria-expanded', 'false');
    content.replaceChildren();
    if (wasOpen) onLayoutChange();
    if (restoreFocus) trigger.focus();
  }

  function status(message, className = '') {
    const line = node('p', 'hint github-status' + (className ? ' ' + className : ''), message);
    line.setAttribute('role', 'status');
    return line;
  }

  function current(ticket) {
    return revision === ticket && !drawer.hidden;
  }

  function renderHeader(mode = 'idle') {
    headerBar.replaceChildren();
    const left = node('div', 'drawer-head-left');
    const right = node('div', 'drawer-head-right');

    if (mode === 'connected') {
      const tabs = node('div', 'drawer-tabs');
      tabs.setAttribute('role', 'tablist');
      tabs.setAttribute('aria-label', 'GitHub views');

      const count = lastDiff?.changes?.stats?.files;
      const changesTab = node('button', 'drawer-tab' + (activeTab === 'changes' ? ' is-active' : ''));
      changesTab.type = 'button';
      changesTab.setAttribute('role', 'tab');
      changesTab.setAttribute('aria-selected', String(activeTab === 'changes'));
      changesTab.append(document.createTextNode('Changes'));
      if (Number.isInteger(count)) changesTab.append(node('span', 'drawer-tab-count', String(count)));
      changesTab.addEventListener('click', () => {
        if (activeTab === 'changes') return;
        activeTab = 'changes';
        refMenuOpen = false;
        if (lastDiff) showDiff(lastDiff);
        else if (lastResource) void loadDiff(lastResource);
      });

      const filesTab = node('button', 'drawer-tab' + (activeTab === 'files' ? ' is-active' : ''));
      filesTab.type = 'button';
      filesTab.setAttribute('role', 'tab');
      filesTab.setAttribute('aria-selected', String(activeTab === 'files'));
      filesTab.textContent = 'Files';
      filesTab.addEventListener('click', () => {
        if (activeTab === 'files') return;
        activeTab = 'files';
        refMenuOpen = false;
        void loadTree(currentTreePath);
      });
      tabs.append(changesTab, filesTab);
      left.append(tabs);

      // Hidden accessible heading kept for aria-labelledby="github-title"
      const title = node('h2', 'sr-only', 'Changes');
      title.id = 'github-title';
      left.append(title);

      if (activeTab === 'changes' && lastDiff?.changes?.files?.length) {
        const modeGroup = node('div', 'drawer-segmented');
        modeGroup.setAttribute('role', 'group');
        modeGroup.setAttribute('aria-label', 'Diff layout');
        const unifiedBtn = iconAction(ICONS.unified(), 'Unified diff', () => {
          if (diffMode === 'unified') return;
          diffMode = 'unified';
          showDiff(lastDiff);
        }, 'drawer-seg-btn' + (diffMode === 'unified' ? ' is-active' : ''));
        unifiedBtn.setAttribute('aria-pressed', String(diffMode === 'unified'));
        const splitBtn = iconAction(ICONS.split(), 'Split diff', () => {
          if (diffMode === 'split') return;
          diffMode = 'split';
          showDiff(lastDiff);
        }, 'drawer-seg-btn' + (diffMode === 'split' ? ' is-active' : ''));
        splitBtn.setAttribute('aria-pressed', String(diffMode === 'split'));
        modeGroup.append(unifiedBtn, splitBtn);
        right.append(modeGroup);
      }

      right.append(iconAction(ICONS.refresh(), 'Refresh diff', () => {
        cachedRefs = null;
        if (activeTab === 'files') {
          if (currentFileView) void loadFile(currentFileView.path);
          else void loadTree(currentTreePath);
        } else if (lastResource) {
          void loadDiff(lastResource);
        }
      }));

      if (rel(lastResource, 'setGitHub', 'PUT')) {
        right.append(iconAction(ICONS.settings(), 'Edit connection', () => showConnection(lastResource)));
      }

      const expandBtn = iconAction(ICONS.expand(), wideMode ? 'Restore drawer width' : 'Expand drawer', () => {
        wideMode = !wideMode;
        layout.style.removeProperty('--drawer-width');
        drawer.classList.toggle('is-wide', wideMode);
        renderHeader(mode);
        onLayoutChange();
      });
      expandBtn.setAttribute('aria-pressed', String(wideMode));
      right.append(expandBtn);
    } else {
      const title = node('h2', '', 'Changes');
      title.id = 'github-title';
      left.append(title);
    }

    const closeBtn = iconAction(ICONS.close(), 'Close changes', () => close());
    closeBtn.id = 'github-close';
    right.append(closeBtn);
    headerBar.append(left, right);
  }

  async function open() {
    const link = rel(thread, 'github', 'GET');
    if (!link) return;
    if (!drawer.hidden) { close(); return; }
    const ticket = ++revision;
    drawer.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    onLayoutChange();
    renderHeader('idle');
    drawer.querySelector('#github-close')?.focus();
    content.replaceChildren(status('Loading thread GitHub connection…'));
    try {
      const result = await request(link);
      if (!current(ticket)) return;
      lastResource = result;
      updateTrigger(result);
      if (result.connection) {
        activeTab = 'changes';
        await loadDiff(result);
      } else {
        showConnection(result);
      }
    } catch (error) {
      if (current(ticket)) {
        const box = node('div', 'github-empty-state');
        box.append(status(error.message), action('Retry', () => { close(false); void open(); }, 'btn-os primary'));
        content.replaceChildren(box);
      }
    }
  }

  async function loadDiff(resource) {
    const link = rel(resource, 'diff', 'GET');
    if (!link) { showConnection(resource); return; }
    const ticket = ++revision;
    lastResource = resource;
    activeTab = 'changes';
    renderHeader('connected');
    content.replaceChildren(status('Loading changes from GitHub…'));
    let result;
    try {
      result = await request(link);
    } catch (error) {
      if (current(ticket)) showDiff(resource, error.message);
      return;
    }
    if (!current(ticket)) return;
    lastResource = result;
    lastDiff = result;
    updateTrigger(result);
    collapsedFiles = new Set();
    if ((result.changes?.files?.length || 0) > 15) {
      for (const file of result.changes.files.slice(15)) collapsedFiles.add(file.path);
    }
    showDiff(result);
  }

  async function saveConnection(editLink, target) {
    const ticket = ++revision;
    const result = await request(editLink, target);
    if (!current(ticket)) return null;
    lastResource = result;
    lastDiff = null;
    cachedRefs = null;
    selectedPath = null;
    fileFilter = '';
    currentTreePath = '';
    currentFileView = null;
    refMenuOpen = false;
    updateTrigger(result);
    if (result.connection) await loadDiff(result);
    else showConnection(result);
    return result;
  }

  function showConnection(resource) {
    renderHeader('connect');
    const edit = rel(resource, 'setGitHub', 'PUT');
    if (!edit) {
      const empty = node('div', 'github-empty-state');
      empty.append(status('This thread has no GitHub connection.'));
      content.replaceChildren(empty);
      return;
    }
    const saved = resource.connection;
    const searchLink = rel(state?.root, 'githubSearch', 'GET');
    const wrap = node('div', 'github-connect-panel');
    const hero = node('div', 'github-connect-hero');
    const emblem = node('div', 'github-emblem');
    emblem.append(ICONS.branch());
    hero.append(
      emblem,
      node('h3', '', saved ? 'Edit GitHub connection' : 'Connect GitHub'),
      node('p', 'hint', 'Pick a repository from GitHub, browse a @username, or paste a PR/commit URL.')
    );
    wrap.append(hero);

    const error = node('p', 'github-error');
    error.setAttribute('role', 'alert');

    let busy = false;
    async function submitTarget(target, form) {
      if (busy) return;
      busy = true;
      error.textContent = '';
      if (form) for (const control of form.elements) control.disabled = true;
      try {
        await saveConnection(edit, target);
      } catch (failure) {
        error.textContent = failure.message;
        if (form) {
          for (const control of form.elements) control.disabled = false;
          setBranchAvailability();
        }
      } finally {
        busy = false;
      }
    }

    // Collect 1-click workspace repository suggestions (current project + other projects).
    const workspaceRepos = [];
    const seenUrls = new Set();
    if (resource.suggestedUrl && resource.suggestedUrl !== saved?.url) {
      seenUrls.add(resource.suggestedUrl.toLowerCase());
      workspaceRepos.push({url: resource.suggestedUrl, name: resource.suggestedUrl.replace(/^https:\/\/github\.com\//i, ''), badge: 'This project'});
    }
    for (const p of state?.projects || []) {
      if (typeof p.repositoryUrl === 'string' && /^https:\/\/github\.com\/[^/]+\/[^/]+/i.test(p.repositoryUrl)) {
        const clean = p.repositoryUrl.replace(/\.git\/?$|\/$/i, '');
        if (!seenUrls.has(clean.toLowerCase()) && clean !== saved?.url) {
          seenUrls.add(clean.toLowerCase());
          workspaceRepos.push({url: clean, name: clean.replace(/^https:\/\/github\.com\//i, ''), badge: p.name});
        }
      }
    }

    const form = node('form', 'github-connection');
    const url = node('input', 'input-os');
    const branch = node('input', 'input-os');

    // Live GitHub Repository & @username Picker (zero copy-pasting needed!)
    if (searchLink) {
      const pickerBox = node('div', 'github-picker-box');
      const searchWrap = node('div', 'github-search-row');
      const searchInput = node('input', 'input-os github-search-input');
      searchInput.type = 'search';
      searchInput.autocomplete = 'off';
      searchInput.spellcheck = false;
      searchInput.setAttribute('aria-label', 'Search GitHub repositories');
      searchInput.placeholder = 'Search repos or type @username…';
      searchWrap.append(ICONS.search(), searchInput);

      const handleBar = node('div', 'github-handle-bar');
      const resultsBox = node('div', 'github-search-results');
      let searchTimer = 0;
      let searchSeq = 0;

      function renderHandleChip() {
        handleBar.replaceChildren();
        const savedHandle = getSavedHandle();
        if (savedHandle) {
          const loadMine = action(`@${savedHandle} repos`, () => {
            searchInput.value = '@' + savedHandle;
            void runSearch('@' + savedHandle);
          }, 'github-quick-chip');
          const clearMine = action('×', () => {
            setSavedHandle('');
            renderHandleChip();
          }, 'github-quick-clear');
          clearMine.setAttribute('aria-label', 'Forget saved GitHub username');
          handleBar.append(loadMine, clearMine);
        }
        for (const repo of workspaceRepos.slice(0, 4)) {
          const chip = action(`${repo.name}`, () => void submitTarget({url: repo.url, branch: null}, form), 'github-quick-chip is-project');
          chip.title = `Connect ${repo.name} (${repo.badge})`;
          handleBar.append(chip);
        }
      }

      function renderRepoCard(repo) {
        const card = action('', () => void submitTarget({url: repo.url, branch: null}, form), 'github-repo-card');
        const head = node('div', 'repo-card-head');
        head.append(node('span', 'repo-card-name', repo.fullName));
        const meta = node('span', 'repo-card-meta');
        if (repo.language) meta.append(node('span', 'repo-card-lang', repo.language));
        if (typeof repo.stargazersCount === 'number' && repo.stargazersCount > 0) {
          const stars = repo.stargazersCount >= 1000 ? `${(repo.stargazersCount / 1000).toFixed(1)}k` : String(repo.stargazersCount);
          meta.append(node('span', 'repo-card-stars', `★ ${stars}`));
        }
        head.append(meta);
        card.append(head);
        if (repo.description) card.append(node('p', 'repo-card-desc', repo.description));
        return card;
      }

      async function runSearch(raw) {
        const q = raw.trim();
        const seq = ++searchSeq;
        if (!q) {
          resultsBox.replaceChildren();
          return;
        }
        // If the user pasted a GitHub URL or owner/repo directly into search, offer instant 1-click connect.
        const direct = normalizeGitHubInput(q);
        if (/^https:\/\/github\.com\/[^/]+\/[^/]+(?:\/pull\/[1-9]\d*(?:\/(?:files|commits))?|\/commit\/[a-f0-9]{7,40})?\/?$/i.test(direct)) {
          const label = shortRepoLabel({url: direct, branch: null});
          const instant = action('', () => void submitTarget({url: direct, branch: null}, form), 'github-repo-card is-direct');
          const head = node('div', 'repo-card-head');
          head.append(node('span', 'repo-card-name', `Connect ${label}`), node('span', 'ref-tag is-pr', 'Direct link'));
          instant.append(head);
          resultsBox.replaceChildren(instant);
          return;
        }
        const isUser = q.startsWith('@');
        const handle = isUser ? q.slice(1).trim() : '';
        if (isUser && !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(handle)) {
          resultsBox.replaceChildren(status('Type a GitHub username after @ (e.g. @octocat).'));
          return;
        }
        if (!isUser && q.length < 2) {
          resultsBox.replaceChildren();
          return;
        }
        resultsBox.replaceChildren(status(isUser ? `Loading @${handle} repositories…` : `Searching GitHub for “${q}”…`));
        try {
          const data = await request(queryLink(searchLink, isUser ? {user: handle} : {q}));
          if (seq !== searchSeq || !resultsBox.isConnected) return;
          if (data.status !== 'ok') {
            resultsBox.replaceChildren(status(REASON_TEXT[data.reason] || 'GitHub search is unavailable.'));
            return;
          }
          if (isUser && data.items.length) {
            setSavedHandle(handle);
            renderHandleChip();
          }
          if (!data.items.length) {
            resultsBox.replaceChildren(status(isUser ? `No public repositories found for @${handle}.` : `No public repositories matched “${q}”.`));
            return;
          }
          resultsBox.replaceChildren(...data.items.map(renderRepoCard));
        } catch (err) {
          if (seq === searchSeq && resultsBox.isConnected) resultsBox.replaceChildren(status(err.message));
        }
      }

      searchInput.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => void runSearch(searchInput.value), 260);
      });
      searchInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          clearTimeout(searchTimer);
          const first = resultsBox.querySelector('button.github-repo-card');
          if (first) first.click();
          else void runSearch(searchInput.value);
        }
      });

      renderHandleChip();
      pickerBox.append(searchWrap);
      if (handleBar.childElementCount) pickerBox.append(handleBar);
      pickerBox.append(resultsBox);
      wrap.append(pickerBox);

      // Automatically load the user's saved @handle repos so returning takes 0 typing!
      const remembered = getSavedHandle();
      if (remembered && !saved) {
        searchInput.value = '@' + remembered;
        void runSearch('@' + remembered);
      }
    } else if (workspaceRepos.length) {
      const first = workspaceRepos[0];
      const suggestion = node('div', 'github-suggestion');
      const copy = node('div', 'github-suggestion-copy');
      copy.append(node('span', 'github-suggestion-kicker', first.badge), node('strong', '', first.name));
      const useBtn = action('Connect', () => void submitTarget({url: first.url, branch: null}, form), 'btn-os primary');
      suggestion.append(copy, useBtn);
      wrap.append(suggestion);
    }

    const divider = node('div', 'github-divider');
    divider.append(node('span', '', saved ? 'Connection details' : 'Or connect by URL, PR, or branch'));
    wrap.append(divider);

    url.type = 'text';
    url.inputMode = 'url';
    url.autocomplete = 'off';
    url.spellcheck = false;
    url.required = true;
    url.maxLength = 200;
    url.placeholder = 'owner/repo or https://github.com/owner/repo/pull/42';
    url.value = saved?.url ?? '';
    branch.autocomplete = 'off';
    branch.spellcheck = false;
    branch.maxLength = 200;
    branch.placeholder = 'Optional branch to compare with default';
    branch.value = saved?.branch ?? '';
    const repoLabel = node('label', '', 'Public GitHub repository or pull request URL');
    repoLabel.append(url);
    const branchLabel = node('label', '', 'Branch (optional)');
    branchLabel.append(branch);

    const controls = node('div', 'github-actions');
    const submit = node('button', 'btn-os primary', saved ? 'Save connection' : 'Connect repository');
    submit.type = 'submit';
    controls.append(submit);
    if (saved) {
      controls.append(
        action('Cancel', () => { if (lastDiff) showDiff(lastDiff); else void loadDiff(resource); }),
        action('Disconnect', () => void submitTarget({url: null}, form), 'btn-os danger')
      );
    }

    function setBranchAvailability() {
      const normalized = normalizeGitHubInput(url.value);
      branch.disabled = /\/(?:pull\/[0-9]+(?:\/(?:files|commits))?|commit\/[a-f0-9]{7,40})\/?$/i.test(normalized);
    }

    form.append(repoLabel, branchLabel, controls, error);
    url.addEventListener('input', setBranchAvailability);
    form.addEventListener('submit', event => {
      event.preventDefault();
      void submitTarget({
        url: normalizeGitHubInput(url.value),
        branch: branch.disabled ? null : branch.value.trim() || null,
      }, form);
    });
    setBranchAvailability();
    wrap.append(form);
    content.replaceChildren(wrap);
    (wrap.querySelector('.github-search-input') || url).focus();
  }

  function renderRefPopover(resource, mount) {
    const popover = node('div', 'github-ref-popover');
    const editLink = rel(resource, 'setGitHub', 'PUT');
    const repoUrl = resource.repository?.url || resource.connection.url.replace(/\/(?:pull|commit)\/.*$/i, '');

    function drawRefs(data) {
      popover.replaceChildren();
      if (!data?.refs) {
        popover.append(status(REASON_TEXT[data?.reason] || 'Could not load branches, pull requests, or commits.'));
        return;
      }
      const {branches, pulls, commits, defaultBranch} = data.refs;
      const sections = [
        ['Pull requests', pulls, item => {
          const btn = action('', () => void switchTarget({url: item.url, branch: null}), 'ref-item');
          const top = node('div', 'ref-item-main');
          top.append(node('span', 'ref-tag is-pr', `#${item.number}`), node('span', 'ref-title', item.title));
          const sub = node('span', 'ref-sub', [item.headRef && item.baseRef ? `${item.headRef} → ${item.baseRef}` : '', item.author ? `@${item.author}` : ''].filter(Boolean).join(' · '));
          btn.append(top);
          if (sub.textContent) btn.append(sub);
          btn.disabled = !editLink;
          return btn;
        }],
        ['Branches', branches, item => {
          const isDefault = item.name === defaultBranch;
          const btn = action('', () => void switchTarget({url: repoUrl, branch: isDefault ? null : item.name}), 'ref-item');
          const top = node('div', 'ref-item-main');
          top.append(node('span', 'ref-title', item.name));
          if (isDefault) top.append(node('span', 'ref-tag', 'default'));
          top.append(node('span', 'ref-sha', item.sha.slice(0, 7)));
          btn.append(top);
          btn.disabled = !editLink;
          return btn;
        }],
        ['Recent commits', commits, item => {
          const btn = action('', () => void switchTarget({url: item.url, branch: null}), 'ref-item');
          const top = node('div', 'ref-item-main');
          top.append(node('span', 'ref-sha', item.shortSha), node('span', 'ref-title', item.message));
          btn.append(top);
          if (item.author) btn.append(node('span', 'ref-sub', `@${item.author}`));
          btn.disabled = !editLink;
          return btn;
        }],
      ];

      let activeSection = pulls.length ? 0 : branches.length ? 1 : 2;
      const tabBar = node('div', 'ref-tabs');
      const list = node('div', 'ref-list');
      function paint() {
        tabBar.replaceChildren();
        sections.forEach(([label, items], idx) => {
          const tab = action(`${label} (${items.length})`, () => { activeSection = idx; paint(); }, 'ref-tab' + (idx === activeSection ? ' is-active' : ''));
          tabBar.append(tab);
        });
        list.replaceChildren();
        const [, items, build] = sections[activeSection];
        if (!items.length) list.append(status('None found.'));
        else for (const item of items) list.append(build(item));
      }
      paint();
      popover.append(tabBar, list);
    }

    async function switchTarget(target) {
      if (!editLink) return;
      refMenuOpen = false;
      popover.remove();
      try {
        await saveConnection(editLink, target);
      } catch (err) {
        notify?.(err.message);
      }
    }

    if (cachedRefs) {
      drawRefs(cachedRefs);
    } else {
      popover.append(status('Loading branches, PRs, and commits…'));
      const refsLink = rel(resource, 'refs', 'GET');
      if (refsLink) {
        const ticket = revision;
        void request(refsLink).then(data => {
          if (!current(ticket) || !popover.isConnected) return;
          cachedRefs = data;
          drawRefs(data);
        }).catch(err => {
          if (current(ticket) && popover.isConnected) popover.replaceChildren(status(err.message));
        });
      }
    }
    mount.append(popover);
  }

  function renderContextBar(resource) {
    const bar = node('div', 'github-context-bar');
    const topRow = node('div', 'github-context-top');
    const repo = resource.repository;
    const repoName = repo?.fullName || resource.connection.url.replace(/^https:\/\/github\.com\//i, '').replace(/\/(?:pull|commit)\/.*$/i, '');
    const repoUrl = repo?.url || 'https://github.com/' + repoName;

    const identity = node('div', 'github-repo-id');
    identity.append(githubLink(repoName, repoUrl, 'github-repo-link'));
    if (repo && typeof repo.stargazersCount === 'number') {
      identity.append(node('span', 'github-meta-chip', `★ ${repo.stargazersCount.toLocaleString()}`));
    }
    if (resource.provenance === 'fixture') {
      identity.append(node('span', 'github-meta-chip is-fixture', 'GitHub fixture data'));
    }

    const diff = resource.changes;
    const refWrap = node('div', 'github-ref-wrap');
    if (diff) {
      const canSwitch = Boolean(rel(resource, 'refs', 'GET'));
      const refBtn = node('button', 'github-ref-btn');
      refBtn.type = 'button';
      refBtn.disabled = !canSwitch;
      refBtn.setAttribute('aria-expanded', String(refMenuOpen));
      refBtn.append(ICONS.branch(), node('span', 'github-ref-label', diff.label));
      if (canSwitch) refBtn.append(ICONS.chevronDown());
      refBtn.addEventListener('click', () => {
        refMenuOpen = !refMenuOpen;
        refBtn.setAttribute('aria-expanded', String(refMenuOpen));
        const existing = refWrap.querySelector('.github-ref-popover');
        if (existing) existing.remove();
        if (refMenuOpen) renderRefPopover(resource, refWrap);
      });
      refWrap.append(refBtn);
      if (refMenuOpen) renderRefPopover(resource, refWrap);
    }

    topRow.append(identity, refWrap);
    bar.append(topRow);

    if (diff) {
      const metaRow = node('div', 'github-context-meta');
      const leftMeta = node('div', 'github-meta-left');
      if (diff.state) leftMeta.append(node('span', `github-pr-state is-${diff.state}`, diff.state));
      if (diff.baseRef && diff.headRef) {
        leftMeta.append(node('span', 'github-branch-flow', `${diff.headRef} → ${diff.baseRef}`));
      }
      if (diff.author) leftMeta.append(node('span', 'github-author', `@${diff.author}`));

      const rightMeta = node('div', 'github-meta-right');
      rightMeta.append(
        node('span', 'stat-add', `+${diff.stats.additions}`),
        node('span', 'stat-del', `−${diff.stats.deletions}`),
        githubLink('Full diff on GitHub', diff.url, 'github-ext-link')
      );
      metaRow.append(leftMeta, rightMeta);
      bar.append(metaRow);

      if (diff.title) bar.append(node('p', 'github-diff-title', diff.title));
    }

    const wsFiles = resource.workspace?.files || [];
    if (wsFiles.length) {
      const ws = node('div', 'github-workspace-strip');
      ws.append(node('span', 'github-ws-label', 'Thread files'));
      for (const f of wsFiles.slice(0, 6)) {
        const chip = node('span', 'github-ws-chip' + (f.inDiff ? ' is-overlap' : ''), f.inDiff ? `${f.path} · in diff` : f.path);
        ws.append(chip);
      }
      bar.append(ws);
    }

    return bar;
  }

  function showDiff(resource, error) {
    if (!resource.connection) { showConnection(resource); return; }
    lastResource = resource;
    activeTab = 'changes';
    renderHeader('connected');

    const root = node('div', 'github-changes-body');
    root.append(renderContextBar(resource));

    const diff = resource.changes;
    if (!diff) {
      const box = node('div', 'github-empty-state');
      box.append(status(error || REASON_TEXT[resource.reason] || 'GitHub changes are unavailable.'));
      root.append(box);
      content.replaceChildren(root);
      return;
    }

    if (diff.partial) {
      root.append(status('Showing a subset of changed files. Open GitHub for the full diff.', 'github-banner'));
    }
    if (!diff.files.length) {
      root.append(status('No changed files in this comparison.'));
      content.replaceChildren(root);
      return;
    }

    // Compact filterable Changed Files jump-list
    const filesSection = node('section', 'github-files-summary');
    const filesHead = node('div', 'github-files-head');
    const toggleList = action('', () => {
      filesCollapsedList = !filesCollapsedList;
      showDiff(resource);
    }, 'github-files-toggle');
    toggleList.append(filesCollapsedList ? ICONS.chevronRight() : ICONS.chevronDown(),
      node('span', '', `Changed files (${diff.files.length})`));
    filesHead.append(toggleList);

    if (diff.files.length > 1) {
      const allCollapsed = diff.files.every(f => collapsedFiles.has(f.path));
      const foldAll = action(allCollapsed ? 'Expand all' : 'Collapse all', () => {
        collapsedFiles = allCollapsed ? new Set() : new Set(diff.files.map(f => f.path));
        showDiff(resource);
      }, 'subtle-link');
      filesHead.append(foldAll);
    }
    filesSection.append(filesHead);

    const cardMap = new Map();
    const listButtons = new Map();

    const filtered = fileFilter.trim()
      ? diff.files.filter(f => f.path.toLowerCase().includes(fileFilter.trim().toLowerCase()))
      : diff.files;

    if (!filesCollapsedList) {
      if (diff.files.length > 3) {
        const search = node('input', 'input-os github-file-filter');
        search.type = 'search';
        search.placeholder = 'Filter changed files…';
        search.setAttribute('aria-label', 'Filter changed files');
        search.value = fileFilter;
        search.addEventListener('input', () => {
          fileFilter = search.value;
          const pos = search.selectionStart;
          showDiff(resource);
          const next = content.querySelector('.github-file-filter');
          if (next) { next.focus(); next.setSelectionRange(pos, pos); }
        });
        filesSection.append(search);
      }

      const fileList = node('ul', 'github-file-list');
      fileList.setAttribute('aria-label', 'Changed files');
      for (const file of filtered) {
        const item = node('li');
        const [letter, tone, label] = STATUS_BADGE[file.status] || STATUS_BADGE.modified;
        const [dir, base] = splitPath(file.path);
        const btn = action('', () => {
          selectedPath = file.path;
          collapsedFiles.delete(file.path);
          for (const [p, b] of listButtons) b.setAttribute('aria-pressed', String(p === selectedPath));
          const card = cardMap.get(file.path);
          if (card) {
            if (card.dataset.collapsed === 'true') {
              showDiff(resource);
              content.querySelector(`[data-diff-path="${CSS.escape(file.path)}"]`)?.scrollIntoView({block: 'start', behavior: 'smooth'});
            } else {
              card.scrollIntoView({block: 'start', behavior: 'smooth'});
            }
          }
        }, 'github-file');
        btn.setAttribute('aria-pressed', String(selectedPath === file.path));

        const badge = node('span', `diff-status-badge ${tone}`, letter);
        badge.title = label;
        const nameWrap = node('span', 'github-filename');
        if (dir) nameWrap.append(node('span', 'path-dir', dir));
        nameWrap.append(node('span', 'path-base', base));
        const counts = node('span', 'github-file-counts');
        if (file.additions > 0) counts.append(node('span', 'stat-add', '+' + file.additions));
        if (file.deletions > 0) counts.append(node('span', 'stat-del', '−' + file.deletions));
        btn.append(badge, nameWrap, counts);
        listButtons.set(file.path, btn);
        item.append(btn);
        fileList.append(item);
      }
      if (!filtered.length) filesSection.append(status('No files match that filter.'));
      else filesSection.append(fileList);
    }
    root.append(filesSection);

    // Collapsible Diff Cards Stack (all changed files, T3 Code / GitHub style)
    const stack = node('div', 'diff-stack');
    for (const file of filtered) {
      const isCollapsed = collapsedFiles.has(file.path);
      const [letter, tone, label] = STATUS_BADGE[file.status] || STATUS_BADGE.modified;
      const card = node('section', 'diff-card' + (isCollapsed ? ' is-collapsed' : ''));
      card.dataset.diffPath = file.path;
      card.dataset.collapsed = String(isCollapsed);

      const head = node('header', 'diff-card-head');
      const foldBtn = action('', () => {
        if (collapsedFiles.has(file.path)) collapsedFiles.delete(file.path);
        else collapsedFiles.add(file.path);
        showDiff(resource);
      }, 'diff-card-toggle');
      foldBtn.setAttribute('aria-expanded', String(!isCollapsed));
      foldBtn.append(isCollapsed ? ICONS.chevronRight() : ICONS.chevronDown());

      const badge = node('span', `diff-status-badge ${tone}`, letter);
      badge.title = label;

      const titleWrap = node('h3', 'diff-card-path');
      if (file.previousPath) {
        titleWrap.append(node('span', 'path-dir', file.previousPath + ' → '));
      }
      const [dir, base] = splitPath(file.path);
      if (dir) titleWrap.append(node('span', 'path-dir', dir));
      titleWrap.append(node('span', 'path-base', base));

      const statsWrap = node('span', 'diff-card-stats');
      statsWrap.append(
        node('span', 'stat-add', `+${file.additions}`),
        node('span', 'stat-del', `−${file.deletions}`),
        diffStatBlocks(file.additions, file.deletions)
      );

      const tools = node('div', 'diff-card-tools');
      tools.append(iconAction(ICONS.copy(), `Copy path ${file.path}`, async () => {
        try { await copyText(file.path); notify?.(`Copied ${file.path}`); }
        catch (err) { notify?.(err.message); }
      }, 'drawer-icon-btn is-sm'));

      if (onAttachToChat) {
        tools.append(iconAction(ICONS.chat(), `Ask about ${file.path}`, () => {
          const excerpt = file.patch ? file.patch.slice(0, 1800) : '(no inline patch)';
          onAttachToChat(`Review the diff in \`${file.path}\` (${diff.label}):\n\`\`\`diff\n${excerpt}\n\`\`\`\n`);
        }, 'drawer-icon-btn is-sm'));
      }

      head.append(foldBtn, badge, titleWrap, statsWrap, tools);
      card.append(head);

      if (!isCollapsed) {
        if (file.patch === null) {
          card.append(status('No inline patch available (binary or oversized file).', 'diff-no-patch'));
        } else {
          card.append(renderDiffView(file, {mode: diffMode}));
        }
      }
      cardMap.set(file.path, card);
      stack.append(card);
    }

    root.append(stack);
    content.replaceChildren(root);
  }

  async function loadTree(path = '') {
    const link = rel(lastResource, 'tree', 'GET');
    if (!link) { showConnection(lastResource); return; }
    const ticket = ++revision;
    currentTreePath = path;
    currentFileView = null;
    activeTab = 'files';
    renderHeader('connected');
    content.replaceChildren(status('Loading repository files…'));
    const params = {};
    if (path) params.path = path;
    if (lastDiff?.changes?.ref) params.ref = lastDiff.changes.ref;
    try {
      const data = await request(Object.keys(params).length ? queryLink(link, params) : link);
      if (!current(ticket)) return;
      showTree(data);
    } catch (err) {
      if (current(ticket)) content.replaceChildren(status(err.message));
    }
  }

  function showTree(data) {
    renderHeader('connected');
    const root = node('div', 'github-files-view');
    const tree = data.tree;
    if (!tree) {
      root.append(status(REASON_TEXT[data.reason] || 'Repository files are unavailable.'));
      content.replaceChildren(root);
      return;
    }
    const bar = node('div', 'repo-breadcrumbs');
    const crumbs = node('nav', 'repo-crumb-trail');
    crumbs.setAttribute('aria-label', 'Repository path');
    const repoLabel = data.repository?.fullName || 'root';
    crumbs.append(action(repoLabel, () => void loadTree(''), 'crumb-btn'));
    if (tree.path) {
      const parts = tree.path.split('/');
      parts.forEach((part, idx) => {
        crumbs.append(node('span', 'crumb-sep', '/'));
        const targetPath = parts.slice(0, idx + 1).join('/');
        crumbs.append(action(part, () => void loadTree(targetPath), 'crumb-btn' + (idx === parts.length - 1 ? ' is-current' : '')));
      });
    }
    const refPill = node('span', 'github-ref-chip', tree.ref.length === 40 ? tree.ref.slice(0, 8) : tree.ref);
    bar.append(crumbs, refPill);
    root.append(bar);

    if (!tree.entries.length) {
      root.append(status('Empty directory.'));
      content.replaceChildren(root);
      return;
    }

    const list = node('ul', 'repo-tree-list');
    list.setAttribute('aria-label', 'Repository entries');
    if (tree.path) {
      const parent = tree.path.includes('/') ? tree.path.slice(0, tree.path.lastIndexOf('/')) : '';
      const up = node('li');
      const btn = action('', () => void loadTree(parent), 'repo-tree-row');
      btn.append(ICONS.folder(), node('span', 'repo-entry-name', '..'));
      up.append(btn);
      list.append(up);
    }
    for (const entry of tree.entries) {
      const li = node('li');
      const btn = action('', () => {
        if (entry.type === 'dir') void loadTree(entry.path);
        else void loadFile(entry.path);
      }, 'repo-tree-row');
      btn.append(
        entry.type === 'dir' ? ICONS.folder() : ICONS.file(),
        node('span', 'repo-entry-name', entry.name),
        entry.type === 'file' ? node('span', 'repo-entry-size', formatBytes(entry.size)) : node('span', 'repo-entry-chevron', '›')
      );
      li.append(btn);
      list.append(li);
    }
    root.append(list);
    if (tree.partial) root.append(status('Showing the first 200 entries.'));
    content.replaceChildren(root);
  }

  async function loadFile(path) {
    const link = rel(lastResource, 'file', 'GET');
    if (!link) return;
    const ticket = ++revision;
    activeTab = 'files';
    renderHeader('connected');
    content.replaceChildren(status(`Loading ${path}…`));
    const params = {path};
    if (lastDiff?.changes?.ref) params.ref = lastDiff.changes.ref;
    try {
      const data = await request(queryLink(link, params));
      if (!current(ticket)) return;
      currentFileView = data.file;
      showFileView(data);
    } catch (err) {
      if (current(ticket)) content.replaceChildren(status(err.message));
    }
  }

  function showFileView(data) {
    renderHeader('connected');
    const root = node('div', 'github-files-view');
    const file = data.file;
    if (!file) {
      root.append(status(REASON_TEXT[data.reason] || 'File unavailable.'));
      content.replaceChildren(root);
      return;
    }
    const parent = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
    const bar = node('div', 'repo-file-bar');
    const back = action('← Files', () => void loadTree(parent), 'btn-os is-compact');
    const pathEl = node('span', 'repo-file-path', file.path);
    const tools = node('div', 'diff-card-tools');
    if (file.content !== null) {
      tools.append(iconAction(ICONS.copy(), `Copy ${file.name}`, async () => {
        try { await copyText(file.content); notify?.(`Copied ${file.name}`); }
        catch (err) { notify?.(err.message); }
      }, 'drawer-icon-btn is-sm'));
      if (onAttachToChat) {
        tools.append(iconAction(ICONS.chat(), `Ask about ${file.path}`, () => {
          const snippet = file.content.slice(0, 2200);
          onAttachToChat(`Question about \`${file.path}\`:\n\`\`\`\n${snippet}\n\`\`\`\n`);
        }, 'drawer-icon-btn is-sm'));
      }
    }
    tools.append(githubLink('GitHub', file.url, 'github-ext-link'));
    bar.append(back, pathEl, tools);
    root.append(bar);

    if (file.binary || file.content === null) {
      root.append(status(`Binary or large file (${formatBytes(file.size)}). Open on GitHub to view.`));
    } else {
      root.append(renderCodeViewer(file.content, file.path));
    }
    content.replaceChildren(root);
  }

  trigger.addEventListener('click', open);
  drawer.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (refMenuOpen) {
        refMenuOpen = false;
        drawer.querySelector('.github-ref-popover')?.remove();
        drawer.querySelector('.github-ref-btn')?.setAttribute('aria-expanded', 'false');
        return;
      }
      close();
    }
  });

  updateTrigger(null);

  return {
    open,
    setThread(resource) {
      thread = resource;
      const ticket = ++threadTicket;
      selectedPath = null;
      fileFilter = '';
      lastResource = null;
      lastDiff = null;
      cachedRefs = null;
      collapsedFiles = new Set();
      currentTreePath = '';
      currentFileView = null;
      refMenuOpen = false;
      close(false);
      updateTrigger(null);
      const link = rel(resource, 'github', 'GET');
      trigger.hidden = !link;
      if (!link) return;
      // Lightweight DB-only check so the thread header reflects its saved GitHub link immediately.
      void request(link).then(result => {
        if (ticket !== threadTicket || thread !== resource) return;
        lastResource = result;
        updateTrigger(result);
      }).catch(() => { /* Keep button available; opening surfaces any real error. */ });
    },
  };
}
