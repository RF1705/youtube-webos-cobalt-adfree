// The local video queue as a desktop-like playlist column beside the video, or
// as a page of its own next to YouTube's left navigation. The selection is
// virtual (no DOM focus), so YouTube's own spatial navigation is not disturbed.
export const VISIBLE_ROWS = 7;
export const PAGE_ROWS = 5;
const REPEAT_MS = 110;
const RELEASE_MS = 700;
const OPEN_GUARD_MS = 500;
const FOCUS_CHECK_MS = 100;
const SEARCH = -1;
const SEARCH_OPEN_MS = 400;
const SEARCH_WAIT_MS = 3000;
const PLAY = 0, UP = 1, REMOVE = 2; // columns of a row

export function panelKey(event) {
  const code = event.keyCode || event.which || 0;
  if (event.key === 'ArrowUp' || code === 38) return 'up';
  if (event.key === 'ArrowDown' || code === 40) return 'down';
  if (event.key === 'ArrowLeft' || code === 37) return 'left';
  if (event.key === 'ArrowRight' || code === 39) return 'right';
  if (event.key === 'Enter' || code === 13) return 'ok';
  if (event.key === 'Escape' || code === 27 || code === 461 || code === 8) return 'back';
  return null;
}

export function installQueuePanel({ win, queue, t }) {
  const doc = win.document;
  let root = null;
  let page = false;
  // The page only shows while its navigation entry has the focus; OK or Right
  // enters it, and until then every key belongs to YouTube.
  let entered = true;
  let focusTimer = null;
  let searchTimer = null;
  let entries = [];
  let selectedId = null; // follows the video when the queue advances
  let selected = 0; // entries.length selects "Clear queue", SEARCH the search field
  let forwarding = false;
  let column = PLAY;
  let first = 0;
  let openedAt = 0;
  let painted = [];
  const held = {};
  let fitted = new Map();

  const now = () => Date.now();
  const isOpen = () => root !== null;

  function element(className, text, parent) {
    const node = doc.createElement('div');
    node.className = className;
    if (text) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }

  function pointer(node, index, target, activate) {
    node.addEventListener('mousemove', () => {
      if (entered && selected === index && column === target) return;
      entered = true;
      selected = index;
      column = target;
      paintSelection();
    });
    node.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      // OK on the remote can also produce a synthetic click.
      if (held.ok || now() - openedAt < OPEN_GUARD_MS) return;
      activate();
    });
  }

  // Cobalt cannot end a two-line text with an ellipsis itself.
  function fitTitle(node, title) {
    const overflows = () => node.scrollHeight > node.clientHeight + 2;
    if (fitted.has(title)) { node.textContent = fitted.get(title); return; }
    if (overflows()) {
      let low = 0, high = title.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        node.textContent = `${title.slice(0, middle).trim()}…`;
        if (overflows()) high = middle - 1;
        else low = middle;
      }
      node.textContent = `${title.slice(0, low).trim()}…`;
    }
    fitted.set(title, node.textContent);
  }

  function videoRow(entry, label, current) {
    const row = element(`ytaf-queue-row${current ? ' ytaf-queue-row--current' : ''}`, '', root);
    element('ytaf-queue-index', label, row);
    const thumb = element('ytaf-queue-thumb', '', row);
    thumb.style.backgroundImage = `url(https://i.ytimg.com/vi/${entry.id}/mqdefault.jpg)`;
    if (entry.duration) element('ytaf-queue-duration', entry.duration, thumb);
    const text = element('ytaf-queue-text', '', row);
    fitTitle(element('ytaf-queue-title', entry.title, text), entry.title);
    if (entry.channel) element('ytaf-queue-channel', entry.channel, text);
    return row;
  }

  function paintSelection() {
    selectedId = entries[selected]?.id || null;
    painted.forEach(({ index, row, buttons }) => {
      row.classList.toggle('ytaf-queue-row--selected', entered && index === selected);
      buttons.forEach((button, offset) => button.classList.toggle('ytaf-queue-button--selected',
        entered && index === selected && column === offset + UP));
    });
  }

  // The navigation has a different width collapsed, expanded and per client.
  function placePage() {
    const rect = doc.querySelector('ytlr-guide-response')?.getBoundingClientRect?.();
    const edge = rect ? rect.right : 0;
    root.style.left = edge > 0 && edge < win.innerWidth * 0.4 ? `${Math.round(edge)}px` : '0';
  }

  const lowest = () => (page && queue.searchLabel() ? SEARCH : 0);

  function render() {
    if (!root) return;
    if (page) placePage();
    const visible = page ? PAGE_ROWS : VISIBLE_ROWS;
    const current = queue.current();
    // The playing video leaves the queue only once playback is confirmed.
    entries = queue.entries().filter(entry => !current || entry.id !== current.id);
    const kept = entries.findIndex(entry => entry.id === selectedId);
    if (kept >= 0) selected = kept;
    else if (selectedId) {
      // The selected video has left: never land on "Clear queue" by itself.
      column = PLAY;
      selected = Math.min(selected, entries.length - 1);
    }
    if (page && !entries.length) selected = SEARCH;
    selected = Math.max(lowest(), Math.min(entries.length, selected));
    if (!entries[selected]) column = PLAY;
    const anchor = Math.max(0, Math.min(selected, entries.length - 1));
    if (anchor < first) first = anchor;
    if (anchor >= first + visible) first = anchor - visible + 1;
    first = Math.max(0, Math.min(first, entries.length - visible));

    root.textContent = '';
    painted = [];
    const header = element('ytaf-queue-header', '', root);
    if (page) {
      if (queue.searchLabel()) {
        const field = element('ytaf-queue-search', queue.searchLabel(), header);
        pointer(field, SEARCH, PLAY, search);
        painted.push({ index: SEARCH, row: field, buttons: [] });
      }
      if (!entries.length) element('ytaf-queue-empty', t('empty'), root);
    } else {
      element('ytaf-queue-next', entries.length ? `${t('next')}: ${entries[0].title}` : t('queue'), header);
      element('ytaf-queue-count', entries.length ? `${t('queue')} (${entries.length})` : t('empty'), header);
    }
    if (current && !page) videoRow(current, '▶', true);
    entries.slice(first, first + visible).forEach((entry, offset) => {
      const index = first + offset;
      const row = videoRow(entry, String(index + 1), false);
      const up = element('ytaf-queue-button ytaf-queue-up', '↑', row);
      const remove = element('ytaf-queue-button ytaf-queue-remove', '✕', row);
      pointer(row, index, PLAY, () => play(entry));
      pointer(up, index, UP, () => queue.moveUp(entry.id));
      pointer(remove, index, REMOVE, () => queue.remove(entry.id));
      // Keep the row's own handler from switching the selection back.
      [up, remove].forEach(button => button.addEventListener('mousemove', event => event.stopPropagation()));
      painted.push({ index, row, buttons: [up, remove] });
    });
    if (entries.length) {
      const row = element('ytaf-queue-row ytaf-queue-row--clear', t('clear'), root);
      pointer(row, entries.length, PLAY, () => queue.clear());
      painted.push({ index: entries.length, row, buttons: [] });
    }
    paintSelection();
  }

  function move(delta) {
    const next = Math.max(lowest(), Math.min(entries.length ? entries.length : lowest(), selected + delta));
    if (next === selected) return;
    selected = next;
    selectedId = null;
    render();
  }

  function play(entry) {
    if (page) close();
    queue.play(entry.id);
  }

  // YouTube leaves the focus in its navigation when the search opens this way;
  // Right moves it on to the keyboard, as it does for the viewer.
  function forwardRight() {
    forwarding = true;
    ['keydown', 'keyup'].forEach(type => {
      const event = doc.createEvent('Event');
      event.initEvent(type, true, true);
      event.key = 'ArrowRight';
      event.keyCode = event.which = 39;
      (doc.activeElement || doc.body).dispatchEvent(event);
    });
    forwarding = false;
  }

  // Back from the search returns to our navigation entry, but YouTube does not
  // run its command again, so show the page from here.
  function watchSearch() {
    const started = now();
    let opened = false, focused = true;
    win.clearInterval(searchTimer);
    searchTimer = win.setInterval(() => {
      const searching = /^#\/search/.test(win.location.hash);
      if (searching) opened = true;
      else if (opened || now() - started > SEARCH_WAIT_MS) { win.clearInterval(searchTimer); return; }
      const before = focused;
      focused = queue.entryFocused();
      if (opened && focused && !before && !root) preview();
    }, FOCUS_CHECK_MS);
  }

  function search() {
    close();
    if (!queue.search()) return;
    win.setTimeout(forwardRight, SEARCH_OPEN_MS);
    watchSearch();
  }

  function activate() {
    if (selected === SEARCH) { search(); return; }
    const entry = entries[selected];
    if (entry && column === UP) queue.moveUp(entry.id);
    else if (entry && column === REMOVE) queue.remove(entry.id);
    else if (entry) play(entry);
    else if (entries.length) queue.clear();
  }

  function open(asPage = false) {
    if (root) close();
    page = asPage;
    entered = true;
    openedAt = now();
    selected = 0;
    selectedId = null;
    first = 0;
    column = PLAY;
    root = element(page ? 'ytaf-queue-panel ytaf-queue-page' : 'ytaf-queue-panel', '');
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', t('queue'));
    root.addEventListener('wheel', event => {
      event.preventDefault();
      event.stopPropagation();
      if (event.deltaY) move(event.deltaY > 0 ? 1 : -1);
    }, { passive: false });
    (doc.body || doc.documentElement).appendChild(root);
    render();
  }

  function enter(value) {
    entered = value;
    column = PLAY;
    paintSelection();
    win.clearInterval(focusTimer);
    // The pointer can move the focus too, so watch it instead of the keys.
    if (!value) focusTimer = win.setInterval(() => { if (!entered && !queue.entryFocused()) close(); }, FOCUS_CHECK_MS);
  }

  function preview() {
    if (root && page) return;
    open(true);
    enter(false);
  }

  function close() {
    if (!root) return;
    win.clearInterval(focusTimer);
    root.parentNode?.removeChild(root);
    root = null;
    fitted = new Map();
    painted = [];
  }

  function consume(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
  }

  function onKey(event) {
    if (forwarding) return;
    const key = panelKey(event);
    if (!key) return;
    const previous = held[key];
    if (event.type === 'keyup') {
      // Release only what this panel took, also when Back has just closed it.
      if (previous) {
        delete held[key];
        consume(event);
      }
      return;
    }
    const time = now();
    // Cobalt may repeat keydown without KeyboardEvent.repeat.
    const repeating = event.repeat || Boolean(previous && time - previous.seen < RELEASE_MS);
    if (!root || !entered) {
      if (previous && repeating) {
        previous.seen = time;
        consume(event);
      } else if (event.type === 'keydown' && (key === 'ok' || key === 'right') && queue.entryFocused()) {
        consume(event);
        held[key] = { seen: time, acted: time };
        if (!root) open(true);
        enter(true);
      }
      return;
    }
    if (event.type !== 'keydown') { consume(event); return; }
    consume(event);
    // The OK press that opened the panel must not start a video; its keyup
    // still belongs to YouTube, so do not record it as held.
    if (key === 'ok' && !previous && time - openedAt < OPEN_GUARD_MS) {
      openedAt = time;
      return;
    }
    const acted = previous && repeating ? previous.acted : 0;
    held[key] = { seen: time, acted: acted || time };
    if (repeating) {
      if ((key !== 'up' && key !== 'down') || time - acted < REPEAT_MS) return;
      held[key].acted = time;
    }
    if (key === 'up') move(-1);
    else if (key === 'down') move(1);
    else if (key === 'right') { if (entries[selected]) column = Math.min(REMOVE, column + 1); paintSelection(); }
    else if (key === 'left' && page && column === PLAY) {
      if (queue.entryFocused()) enter(false); // back to the navigation
      else close();
    }
    else if (key === 'left') { column = Math.max(PLAY, column - 1); paintSelection(); }
    else if (key === 'ok') activate();
    else if (page && queue.entryFocused()) enter(false);
    else close();
  }

  ['keydown', 'keypress', 'keyup'].forEach(type => win.addEventListener(type, onKey, true));
  // The settings menu is modal and needs the same keys.
  doc.addEventListener('ytaf-ui-visibility-changed', event => {
    if (event.detail?.open) close();
  });
  // A click into the navigation leaves the page.
  win.addEventListener('mousedown', event => {
    if (page && root && !root.contains(event.target)) close();
  }, true);
  // Titles of videos outside the queue are known only once they are running.
  doc.addEventListener('playing', render, true);
  const panel = { open, preview, close, isOpen, toggle: () => (root ? close() : open()) };
  queue.bindPanel({ open, preview, toggle: panel.toggle, changed: render });
  return panel;
}
