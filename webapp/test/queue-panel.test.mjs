import test from 'node:test';
import assert from 'node:assert/strict';
import { installQueuePanel, PAGE_ROWS, VISIBLE_ROWS } from '../src/queue-panel.mjs';

class Node {
  constructor() {
    this.children = []; this.style = {}; this.listeners = {}; this.className = ''; this.text = '';
    this.classList = { toggle: (name, on) => {
      const names = this.className.split(' ').filter(item => item && item !== name);
      if (on) names.push(name);
      this.className = names.join(' ');
    } };
  }
  set textContent(value) { this.text = value; this.children = []; }
  get textContent() { return this.text + this.children.map(child => child.textContent).join('|'); }
  appendChild(child) { child.parentNode = this; this.children.push(child); }
  removeChild(child) { this.children = this.children.filter(item => item !== child); }
  setAttribute() {}
  addEventListener(name, fn) { this.listeners[name] = fn; }
  all(name) {
    return this.children.flatMap(child => [
      ...(child.className.split(' ').includes(name) ? [child] : []), ...child.all(name)]);
  }
}

function setup(t, count = 3) {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const body = new Node(), listeners = {}, docListeners = {}, played = [];
  let entries = Array.from({ length: count }, (_, i) => ({ id: `id${i}`, title: `Video ${i}` }));
  let bound, focused = false, tick = null;
  const change = next => { entries = next; bound.changed(); };
  const queue = { entries: () => entries, current: () => ({ id: 'now', title: 'Now' }),
    play: id => played.push(id), remove: id => change(entries.filter(entry => entry.id !== id)),
    moveUp: id => { const i = entries.findIndex(entry => entry.id === id);
      if (i > 0) { const next = [...entries]; [next[i - 1], next[i]] = [next[i], next[i - 1]]; change(next); } },
    entryFocused: () => focused, searchLabel: () => 'Search', search: () => played.push('search') && false, clear: () => change([]), bindPanel: value => { bound = value; } };
  const win = { innerWidth: 1920, setInterval: fn => { tick = fn; return 1; }, clearInterval: () => { tick = null; }, addEventListener: (name, fn) => { listeners[name] = fn; }, document: { body,
    querySelector: () => ({ getBoundingClientRect: () => ({ right: 400 }) }),
    createElement: () => new Node(), addEventListener: (name, fn) => { docListeners[name] = fn; } } };
  const panel = installQueuePanel({ win, queue, t: key => key });
  // Returns whether the panel kept the event from YouTube.
  const send = (type, keyCode) => {
    let taken = false;
    listeners[type]({ type, keyCode, preventDefault() { taken = true; }, stopPropagation() {} });
    return taken;
  };
  const press = keyCode => {
    t.mock.timers.tick(1000);
    const down = send('keydown', keyCode);
    assert.equal(send('keyup', keyCode), down);
    return down;
  };
  const selected = () => body.all('ytaf-queue-row--selected').map(row => row.textContent).join();
  return { body, panel, played, send, press, selected, change, docListeners, entries: () => entries,
    focus: value => { focused = value; tick?.(); }, tick: ms => t.mock.timers.tick(ms) };
}
const UP = 38, DOWN = 40, RIGHT = 39, OK = 13, BACK = 461;

test('closed panel leaves every key to YouTube; open panel plays, removes, clears and closes', t => {
  const p = setup(t);
  assert.equal(p.press(DOWN), false);
  p.panel.open();
  assert.match(p.body.textContent, /next: Video 0/);
  assert.equal(p.body.all('ytaf-queue-row--current').length, 1);
  p.press(DOWN); p.press(OK);
  assert.deepEqual(p.played, ['id1']);
  p.press(RIGHT); p.press(OK);
  assert.deepEqual(p.entries().map(entry => entry.id), ['id1', 'id0', 'id2']);
  assert.match(p.selected(), /Video 1/);
  p.press(RIGHT); p.press(OK);
  assert.deepEqual(p.entries().map(entry => entry.id), ['id0', 'id2']);
  p.press(OK); // The remove selection must not carry over to the next video.
  assert.deepEqual(p.played, ['id1', 'id0']);
  p.press(DOWN); p.press(DOWN); p.press(OK);
  assert.deepEqual(p.entries(), []);
  assert.match(p.body.textContent, /empty/);
  assert.equal(p.press(BACK), true);
  assert.equal(p.panel.isOpen(), false);
  assert.equal(p.press(BACK), false);
});

test('OK press that opened the panel starts nothing and its release reaches YouTube', t => {
  const p = setup(t);
  p.panel.open();
  assert.equal(p.send('keydown', OK), true);
  p.tick(400);
  p.send('keydown', OK);
  assert.equal(p.send('keyup', OK), false);
  assert.deepEqual(p.played, []);
  p.press(OK);
  assert.deepEqual(p.played, ['id0']);
});

test('holding OK acts once, holding Down scrolls a bounded window', t => {
  const p = setup(t, 30);
  p.panel.open();
  p.tick(1000);
  for (let i = 0; i < 20; i++) { p.send('keydown', OK); p.tick(100); }
  p.send('keyup', OK);
  assert.deepEqual(p.played, ['id0']);
  for (let i = 0; i < 10; i++) { p.send('keydown', DOWN); p.tick(120); }
  p.send('keyup', DOWN);
  assert.match(p.selected(), /Video 10/);
  assert.equal(p.body.all('ytaf-queue-remove').length, VISIBLE_ROWS);
  p.press(UP);
  assert.match(p.selected(), /Video 9/);
});

test('selection follows its video when the queue advances; settings menu closes the panel', t => {
  const p = setup(t);
  p.panel.open();
  p.press(DOWN);
  p.change(p.entries().slice(1));
  assert.match(p.selected(), /Video 1/);
  p.docListeners['ytaf-ui-visibility-changed']({ detail: { open: true } });
  assert.equal(p.body.children.length, 0);
});

test('selection never moves to "Clear queue" when the selected last video leaves', t => {
  const p = setup(t);
  p.panel.open();
  p.press(DOWN); p.press(DOWN); p.press(OK);
  p.change(p.entries().slice(0, 2));
  assert.match(p.selected(), /Video 1/);
  p.press(OK);
  assert.deepEqual(p.played, ['id2', 'id1']);
  assert.equal(p.entries().length, 2);
});

test('page previews with the navigation focus and takes keys only after OK or Right', t => {
  const LEFT = 37;
  const p = setup(t, 30);
  p.focus(true);
  p.panel.preview();
  const root = p.body.children[0];
  assert.equal(root.style.left, '400px');
  assert.equal(root.all('ytaf-queue-remove').length, PAGE_ROWS);
  assert.equal(p.selected(), '');
  assert.equal(p.press(DOWN), false);
  assert.equal(p.press(BACK), false);
  assert.equal(p.press(OK), true);
  assert.deepEqual(p.played, []);
  assert.match(p.selected(), /Video 0/);
  p.press(RIGHT); p.press(LEFT);
  assert.match(p.selected(), /Video 0/);
  p.press(LEFT);
  assert.equal(p.selected(), '');
  assert.equal(p.press(UP), false);
  p.focus(false);
  assert.equal(p.panel.isOpen(), false);
  assert.equal(p.press(OK), false);
  p.focus(true);
  p.press(RIGHT); p.press(UP);
  assert.equal(p.selected(), 'Search');
  p.press(RIGHT); p.press(OK);
  assert.deepEqual(p.played, ['search']);
  assert.equal(p.panel.isOpen(), false);
  p.press(RIGHT); p.press(OK);
  assert.deepEqual(p.played, ['search', 'id0']);
  assert.equal(p.panel.isOpen(), false);
});
