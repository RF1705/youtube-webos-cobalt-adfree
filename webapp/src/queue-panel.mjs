// Desktop-like playlist column for the local video queue. The selection is
// virtual (no DOM focus), so YouTube's own spatial navigation is not disturbed.
export const VISIBLE_ROWS = 7;
const REPEAT_MS = 110;
const RELEASE_MS = 700;
const OPEN_GUARD_MS = 500;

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
  let entries = [];
  let selectedId = null; // follows the video when the queue advances
  let selected = 0; // entries.length selects "Clear queue"
  let removing = false;
  let first = 0;
  let openedAt = 0;
  let painted = [];
  const held = {};

  const now = () => Date.now();
  const isOpen = () => root !== null;

  function element(className, text, parent) {
    const node = doc.createElement('div');
    node.className = className;
    if (text) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }

  function pointer(node, index, remove, activate) {
    node.addEventListener('mousemove', () => {
      if (selected === index && removing === remove) return;
      selected = index;
      removing = remove;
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

  function videoRow(entry, label, current) {
    const row = element(`ytaf-queue-row${current ? ' ytaf-queue-row--current' : ''}`, '', root);
    element('ytaf-queue-index', label, row);
    const thumb = element('ytaf-queue-thumb', '', row);
    thumb.style.backgroundImage = `url(https://i.ytimg.com/vi/${entry.id}/mqdefault.jpg)`;
    if (entry.duration) element('ytaf-queue-duration', entry.duration, thumb);
    const text = element('ytaf-queue-text', '', row);
    element('ytaf-queue-title', entry.title, text);
    if (entry.channel) element('ytaf-queue-channel', entry.channel, text);
    return row;
  }

  function paintSelection() {
    selectedId = entries[selected]?.id || null;
    painted.forEach(({ index, row, remove }) => {
      row.classList.toggle('ytaf-queue-row--selected', index === selected);
      if (remove) remove.classList.toggle('ytaf-queue-remove--selected', index === selected && removing);
    });
  }

  function render() {
    if (!root) return;
    const current = queue.current();
    // The playing video leaves the queue only once playback is confirmed.
    entries = queue.entries().filter(entry => !current || entry.id !== current.id);
    const kept = entries.findIndex(entry => entry.id === selectedId);
    if (kept >= 0) selected = kept;
    else if (selectedId) removing = false;
    selected = Math.max(0, Math.min(entries.length, selected));
    if (selected === entries.length) removing = false;
    const anchor = Math.min(selected, Math.max(0, entries.length - 1));
    if (anchor < first) first = anchor;
    if (anchor >= first + VISIBLE_ROWS) first = anchor - VISIBLE_ROWS + 1;
    first = Math.max(0, Math.min(first, entries.length - VISIBLE_ROWS));

    root.textContent = '';
    painted = [];
    const header = element('ytaf-queue-header', '', root);
    element('ytaf-queue-next', entries.length ? `${t('next')}: ${entries[0].title}` : t('queue'), header);
    element('ytaf-queue-count', entries.length ? `${t('queue')} (${entries.length})` : t('empty'), header);
    if (current) videoRow(current, '▶', true);
    entries.slice(first, first + VISIBLE_ROWS).forEach((entry, offset) => {
      const index = first + offset;
      const row = videoRow(entry, String(index + 1), false);
      const remove = element('ytaf-queue-remove', '✕', row);
      pointer(row, index, false, () => queue.play(entry.id));
      pointer(remove, index, true, () => queue.remove(entry.id));
      // Keep the row's own handler from switching the selection back.
      remove.addEventListener('mousemove', event => event.stopPropagation());
      painted.push({ index, row, remove });
    });
    if (entries.length) {
      const row = element('ytaf-queue-row ytaf-queue-row--clear', t('clear'), root);
      pointer(row, entries.length, false, () => queue.clear());
      painted.push({ index: entries.length, row });
    }
    paintSelection();
  }

  function move(delta) {
    const next = Math.max(0, Math.min(entries.length, selected + delta));
    if (next === selected) return;
    selected = next;
    selectedId = null;
    render();
  }

  function activate() {
    const entry = entries[selected];
    if (entry && removing) queue.remove(entry.id);
    else if (entry) queue.play(entry.id);
    else if (entries.length) queue.clear();
  }

  function open() {
    if (root) return;
    openedAt = now();
    selected = 0;
    selectedId = null;
    first = 0;
    removing = false;
    root = element('ytaf-queue-panel', '');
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

  function close() {
    if (!root) return;
    root.parentNode?.removeChild(root);
    root = null;
    painted = [];
  }

  function consume(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
  }

  function onKey(event) {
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
    if (!root) {
      if (previous && repeating) {
        previous.seen = time;
        consume(event);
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
    else if (key === 'right') { removing = selected < entries.length; paintSelection(); }
    else if (key === 'left') { removing = false; paintSelection(); }
    else if (key === 'ok') activate();
    else close();
  }

  ['keydown', 'keypress', 'keyup'].forEach(type => win.addEventListener(type, onKey, true));
  // The settings menu is modal and needs the same keys.
  doc.addEventListener('ytaf-ui-visibility-changed', event => {
    if (event.detail?.open) close();
  });
  // Titles of videos outside the queue are known only once they are running.
  doc.addEventListener('playing', render, true);
  const panel = { open, close, isOpen, toggle: () => (root ? close() : open()) };
  queue.bindPanel({ open, toggle: panel.toggle, changed: render });
  return panel;
}
