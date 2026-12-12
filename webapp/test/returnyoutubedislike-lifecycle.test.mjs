import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import {
    applyLabelTypography,
    resolveDislikeCountTypography
} from '../src/returnyoutubedislike-typography.mjs';

function createClassList() {
    const classes = new Set();
    return {
        add(...items) {
            items.forEach((item) => classes.add(item));
        },
        remove(...items) {
            items.forEach((item) => classes.delete(item));
        },
        contains(item) {
            return classes.has(item);
        },
        values() {
            return Array.from(classes);
        }
    };
}

function createMockElement(tagName = 'div') {
    const attrs = new Map();
    const el = {
        tagName: tagName.toUpperCase(),
        className: '',
        classList: createClassList(),
        children: [],
        parentElement: null,
        parentNode: null,
        style: {},
        _textContent: '',
        id: '',
        get firstChild() {
            return this.children[0] || null;
        },
        get textContent() {
            return this._textContent;
        },
        set textContent(value) {
            this._textContent = String(value);
        },
        setAttribute(key, value) {
            attrs.set(key, String(value));
            if (key === 'id') this.id = String(value);
        },
        getAttribute(key) {
            return attrs.has(key) ? attrs.get(key) : null;
        },
        removeAttribute(key) {
            attrs.delete(key);
        },
        appendChild(child) {
            child.parentElement = this;
            child.parentNode = this;
            this.children.push(child);
            return child;
        },
        insertBefore(newNode, refNode) {
            newNode.parentElement = this;
            newNode.parentNode = this;
            const idx = this.children.indexOf(refNode);
            if (idx >= 0) {
                this.children.splice(idx, 0, newNode);
            } else {
                this.children.push(newNode);
            }
            return newNode;
        },
        removeChild(child) {
            const idx = this.children.indexOf(child);
            if (idx >= 0) {
                this.children.splice(idx, 1);
                child.parentElement = null;
                child.parentNode = null;
            }
            return child;
        },
        contains(target) {
            if (target === this) return true;
            return this.children.some((child) => child.contains(target));
        },
        querySelector(selector) {
            if (selector === 'yt-formatted-string') {
                return this.children.find((c) => c.tagName === 'YT-FORMATTED-STRING') || null;
            }
            if (selector === '.ytaf-ryd-count-span') {
                for (const child of this.children) {
                    if (child.className.split(/\s+/).includes('ytaf-ryd-count-span')) return child;
                    const nested = child.querySelector(selector);
                    if (nested) return nested;
                }
                return null;
            }
            return null;
        },
        querySelectorAll() {
            return [];
        }
    };
    return el;
}

function createRydHarness({ initialVideoId = 'videoA' } = {}) {
    let nextTimerId = 1;
    const activeTimers = new Map();
    const clearedTimerIds = new Set();

    const fakeSetTimeout = (fn, delay = 0) => {
        const id = nextTimerId++;
        activeTimers.set(id, { id, fn, delay });
        return id;
    };

    const fakeClearTimeout = (id) => {
        if (id == null) return;
        clearedTimerIds.add(id);
        activeTimers.delete(id);
    };

    const xhrs = [];
    class MockXMLHttpRequest {
        constructor() {
            this.status = 0;
            this.responseText = '';
            this.timeout = 0;
            this.aborted = false;
            this.abortCalls = 0;
            this.onload = null;
            this.onerror = null;
            this.ontimeout = null;
            this.onabort = null;
            this.url = '';
            xhrs.push(this);
        }
        open(_method, url) {
            this.url = url;
        }
        send() {}
        abort() {
            this.abortCalls += 1;
            this.aborted = true;
            if (typeof this.onabort === 'function') {
                this.onabort();
            }
        }
        triggerLoad(status, bodyObj) {
            this.status = status;
            this.responseText = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
            if (typeof this.onload === 'function') {
                this.onload();
            }
        }
        triggerError(status = 0) {
            this.status = status;
            if (typeof this.onerror === 'function') {
                this.onerror();
            }
        }
    }

    const observers = [];
    class MockMutationObserver {
        constructor(callback) {
            this.callback = callback;
            this.target = null;
            this.disconnected = false;
            this.disconnectCalls = 0;
            observers.push(this);
        }
        observe(target) {
            this.target = target;
            this.disconnected = false;
        }
        disconnect() {
            this.disconnected = true;
            this.disconnectCalls += 1;
        }
        trigger(records = []) {
            if (!this.disconnected) {
                this.callback(records, this);
            }
        }
    }

    let dislikeButton = null;
    let dislikeLabel = null;
    function installDislikeButton() {
        dislikeButton = createMockElement('button');
        dislikeLabel = createMockElement('yt-formatted-string');
        dislikeLabel.textContent = 'Dislike';
        dislikeButton.appendChild(dislikeLabel);
        doc.body.appendChild(dislikeButton);
        return { button: dislikeButton, label: dislikeLabel };
    }

    const listeners = new Map();
    const doc = {
        readyState: 'complete',
        documentElement: createMockElement('html'),
        body: createMockElement('body'),
        activeElement: null,
        createElement(tag) {
            return createMockElement(tag);
        },
        getElementById(id) {
            const walk = (node) => {
                if (node.id === id) return node;
                for (const child of node.children) {
                    const found = walk(child);
                    if (found) return found;
                }
                return null;
            };
            return walk(this.body);
        },
        contains(node) {
            return this.body.contains(node);
        },
        querySelector(selector) {
            if (selector === '[idomkey="dislike-button"]') {
                return dislikeButton && this.body.contains(dislikeButton) ? dislikeButton : null;
            }
            return null;
        },
        querySelectorAll() {
            return [];
        },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        dispatchEvent(evt) {
            const set = listeners.get(evt.type);
            if (!set) return;
            for (const fn of Array.from(set)) {
                fn(evt);
            }
        }
    };

    doc.activeElement = doc.body;

    const loc = {
        hash: `#/watch?v=${initialVideoId}`,
        search: '',
        href: `https://www.youtube.com/tv#/watch?v=${initialVideoId}`
    };

    const win = {
        returnYoutubeDislike: null,
        addEventListener() {},
        getComputedStyle() {
            return {
                fontSize: '18px',
                lineHeight: '22px',
                fontWeight: '500',
                letterSpacing: '0px'
            };
        }
    };

    const source = readFileSync(new URL('../src/returnyoutubedislike.js', import.meta.url), 'utf8')
        .replace(/import\s+['"][^'"]+['"];\s*/g, '')
        .replace(/import\s+\{[\s\S]*?\}\s+from\s+['"][^'"]+['"];\s*/g, '')
        .replace(/export function /g, 'function ');

    const context = vm.createContext({
        window: win,
        document: doc,
        location: loc,
        URLSearchParams,
        XMLHttpRequest: MockXMLHttpRequest,
        MutationObserver: MockMutationObserver,
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout,
        configRead: (key) => key === 'enableReturnYouTubeDislike',
        applyLabelTypography,
        resolveDislikeCountTypography,
        Date,
        console
    });

    vm.runInContext(
        `${source}\nthis.__exports = { ReturnYouTubeDislike, loadReturnYouTubeDislikeForCurrentVideo };`,
        context
    );

    const { ReturnYouTubeDislike, loadReturnYouTubeDislikeForCurrentVideo } = context.__exports;

    return {
        ReturnYouTubeDislike,
        loadReturnYouTubeDislikeForCurrentVideo,
        window: win,
        document: doc,
        location: loc,
        xhrs,
        observers,
        activeTimers,
        clearedTimerIds,
        installDislikeButton,
        setVideoId(videoId) {
            loc.hash = `#/watch?v=${videoId}`;
            loc.href = `https://www.youtube.com/tv#/watch?v=${videoId}`;
        },
        runAllTimers(maxIterations = 200) {
            let count = 0;
            while (activeTimers.size > 0 && count < maxIterations) {
                const [id, entry] = activeTimers.entries().next().value;
                activeTimers.delete(id);
                entry.fn();
                count += 1;
            }
        },
        getButtonCountText() {
            const span = dislikeLabel?.querySelector('.ytaf-ryd-count-span');
            return span ? span.textContent : null;
        },
        activeButtonObservers() {
            return observers.filter((o) => !o.disconnected && o.target === dislikeButton);
        }
    };
}

test('destroy aborts in-flight XHR and ignores late success or failure callbacks on the next video', () => {
    const h = createRydHarness({ initialVideoId: 'videoA' });
    const { button } = h.installDislikeButton();

    h.loadReturnYouTubeDislikeForCurrentVideo();
    const instanceA = h.window.returnYoutubeDislike;
    const xhrA = h.xhrs[0];
    assert.ok(xhrA, 'expected XHR for videoA');
    assert.equal(xhrA.abortCalls, 0);

    // Switch to videoB while videoA XHR is still in-flight
    h.setVideoId('videoB');
    h.loadReturnYouTubeDislikeForCurrentVideo();
    const instanceB = h.window.returnYoutubeDislike;
    const xhrB = h.xhrs[1];

    assert.equal(instanceA.destroyed, true);
    assert.equal(xhrA.abortCalls, 1, 'destroy() must abort in-flight XHR');
    assert.equal(instanceA.fetchStatus, 'fetching', 'onabort must not mutate destroyed instance state');

    // Video B finishes loading with 42 dislikes
    xhrB.triggerLoad(200, { dislikes: 42 });
    assert.equal(h.getButtonCountText(), '42');
    assert.equal(h.activeButtonObservers().length, 1);

    // Even if a stale success or error callback fires later (e.g. Cobalt XHR where abort was ignored)
    xhrA.onload({ target: xhrA });
    xhrA.status = 200;
    xhrA.responseText = JSON.stringify({ dislikes: 9999 });
    xhrA.onload();
    xhrA.triggerError(500);

    // Next video's count and observer must remain untouched
    assert.equal(h.getButtonCountText(), '42');
    assert.equal(instanceA.dislikes, 'n/a');
    assert.equal(instanceA.dislikeButton, null);
    assert.equal(h.activeButtonObservers().length, 1);
    assert.equal(h.activeButtonObservers()[0].target, button);
    assert.equal(instanceB.destroyed, false);
});

test('destroy clears the 900 ms handleGlobalActivate timer so it cannot revive on the next video', () => {
    const h = createRydHarness({ initialVideoId: 'videoA' });
    h.installDislikeButton();

    h.loadReturnYouTubeDislikeForCurrentVideo();
    const instanceA = h.window.returnYoutubeDislike;

    // Trigger OK/Enter press which schedules both 250ms and 900ms timers
    h.document.dispatchEvent({ type: 'keydown', keyCode: 13 });
    const timer900 = Array.from(h.activeTimers.values()).find((t) => t.delay === 900);
    assert.ok(timer900, 'expected 900ms activateRefreshTimer to be scheduled');

    // Switch to videoB
    h.setVideoId('videoB');
    h.loadReturnYouTubeDislikeForCurrentVideo();
    const instanceB = h.window.returnYoutubeDislike;

    assert.equal(h.clearedTimerIds.has(timer900.id), true, 'destroy() must clear the 900ms activateRefreshTimer');
    assert.equal(h.activeTimers.has(timer900.id), false);

    // Complete videoB XHR and flush all remaining timers
    h.xhrs[1].triggerLoad(200, { dislikes: 77 });
    h.runAllTimers();

    assert.equal(h.getButtonCountText(), '77');
    assert.equal(instanceA.dislikeButton, null);
    assert.equal(h.activeButtonObservers().length, 1);
    assert.equal(instanceB.dislikes, 77);
});

test('rapid video transitions leave only the active instance observing the dislike button', () => {
    const h = createRydHarness({ initialVideoId: 'video1' });
    const { button } = h.installDislikeButton();

    // Rapidly transition video1 -> video2 -> video3 with OK presses and pending XHRs
    h.loadReturnYouTubeDislikeForCurrentVideo();
    const inst1 = h.window.returnYoutubeDislike;
    h.document.dispatchEvent({ type: 'keydown', keyCode: 13 });

    h.setVideoId('video2');
    h.loadReturnYouTubeDislikeForCurrentVideo();
    const inst2 = h.window.returnYoutubeDislike;
    h.document.dispatchEvent({ type: 'click', target: h.document.body });

    h.setVideoId('video3');
    h.loadReturnYouTubeDislikeForCurrentVideo();
    const inst3 = h.window.returnYoutubeDislike;

    // Resolve video3 XHR, and also attempt stale callbacks on video1/video2 XHRs
    h.xhrs[2].triggerLoad(200, { dislikes: 1234 });
    h.xhrs[0].triggerLoad(200, { dislikes: 111 });
    h.xhrs[1].triggerLoad(200, { dislikes: 222 });
    h.runAllTimers();

    assert.equal(inst1.destroyed, true);
    assert.equal(inst2.destroyed, true);
    assert.equal(inst3.destroyed, false);
    assert.equal(h.getButtonCountText(), '1.2K');

    // Only one active MutationObserver should be attached to the dislike button
    const activeObservers = h.activeButtonObservers();
    assert.equal(activeObservers.length, 1);
    assert.equal(activeObservers[0], inst3.dislikeButtonObserver);
    assert.equal(activeObservers[0].target, button);

    // Triggering a button mutation must not cause a competing observer loop
    let applyCount = 0;
    const origApply = inst3.applyDislikeCount.bind(inst3);
    inst3.applyDislikeCount = () => {
        applyCount += 1;
        origApply();
    };
    activeObservers[0].trigger();
    assert.equal(applyCount, 1);
    assert.equal(h.getButtonCountText(), '1.2K');
});
