import './returnyoutubedislike.css';
import { configRead } from './config';
import {
    applyLabelTypography,
    resolveDislikeCountTypography
} from './returnyoutubedislike-typography.mjs';

const RYD_API = 'https://returnyoutubedislikeapi.com/votes';

const DESCRIPTION_SELECTORS = {
    panel: 'ytlr-video-description-header-renderer, ytlr-structured-description-content-renderer',
    standardContainer: '.ytLrVideoDescriptionHeaderRendererFactoidContainer',
    compactContainer: '.rznqCe',
    stdFactoid: '.ytLrVideoDescriptionHeaderRendererFactoid',
    stdValue: '.ytLrVideoDescriptionHeaderRendererValue',
    stdLabel: '.ytLrVideoDescriptionHeaderRendererLabel',
    cptFactoid: '.nOJlw',
    cptValue: '.axf6h',
    cptLabel: '.Ph2lNb'
};

const BUTTON_RETRY_DELAYS = [0, 120, 300, 700, 1500, 3000, 6000];

function getVideoIDFromLocation() {
    try {
        const candidates = [location.hash, location.search, location.href];

        for (const candidate of candidates) {
            if (!candidate) continue;
            const normalized = candidate.startsWith('#') ? candidate.substring(1) : candidate;
            const questionMarkIndex = normalized.indexOf('?');
            const query = questionMarkIndex >= 0 ? normalized.substring(questionMarkIndex) : normalized;
            const fromParams = new URLSearchParams(query).get('v');
            if (fromParams) return fromParams;

            const match = normalized.match(/(?:[?&]|^)v=([^&]+)/);
            if (match) return decodeURIComponent(match[1]);
        }

        const playerResponse = window.ytInitialPlayerResponse;
        if (playerResponse?.videoDetails?.videoId) return playerResponse.videoDetails.videoId;

        const playerResponseText = window.ytplayer?.config?.args?.player_response;
        if (playerResponseText) {
            const parsed = JSON.parse(playerResponseText);
            if (parsed?.videoDetails?.videoId) return parsed.videoDetails.videoId;
        }

        return window.__ytafLastVideoId || null;
    } catch (err) {
        const match = location.hash.match(/(?:[?&]|^)v=([^&]+)/);
        return match ? decodeURIComponent(match[1]) : window.__ytafLastVideoId || null;
    }
}

function formatCount(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '';
    if (number >= 1000000) return `${(number / 1000000).toFixed(1)}M`;
    if (number >= 1000) return `${(number / 1000).toFixed(1)}K`;
    return `${number}`;
}

function requestJSON(url, timeout, onSuccess, onFailure) {
    const xhr = new XMLHttpRequest();
    let finished = false;
    const finishSuccess = (...args) => {
        if (finished) return;
        finished = true;
        clearTimeout(watchdog);
        onSuccess(...args);
    };
    const finishFailure = (...args) => {
        if (finished) return;
        finished = true;
        clearTimeout(watchdog);
        onFailure(...args);
    };
    const watchdog = setTimeout(() => {
        try {
            xhr.abort();
        } catch (err) {
            // Some Cobalt XHR implementations throw if aborting a blocked request.
        }
        finishFailure(new Error('RYD watchdog timeout'), xhr.status || 'n/a', '');
    }, timeout + 1200);

    xhr.onload = () => {
        const body = xhr.responseText || '';
        if (xhr.status < 200 || xhr.status >= 300) {
            finishFailure(new Error(`RYD returned ${xhr.status}`), xhr.status, body);
            return;
        }

        try {
            finishSuccess(JSON.parse(body || '{}'), xhr.status, body);
        } catch (err) {
            finishFailure(new Error(`RYD parse failed: ${err.message || err}`), xhr.status, body);
        }
    };

    xhr.onerror = () => finishFailure(new Error('RYD request failed'), xhr.status || 'n/a');
    xhr.ontimeout = () => finishFailure(new Error('RYD request timed out'), xhr.status || 'n/a');
    xhr.onabort = () => finishFailure(new Error('RYD request aborted'), xhr.status || 'n/a');
    xhr.open('GET', url);
    xhr.timeout = timeout;
    xhr.send();

    return {
        abort() {
            clearTimeout(watchdog);
            try {
                xhr.abort();
            } catch (err) {
                // Some Cobalt XHR implementations throw if aborting a blocked request.
            }
        }
    };
}

function findDislikeButton() {
    return document.querySelector('[idomkey="dislike-button"]');
}

function findDislikeLabel(button) {
    if (!button) return null;
    return button.querySelector('yt-formatted-string');
}

function setButtonDisplayState(button, state) {
    if (!button) return;

    button.classList.remove(
        'ytaf-ryd-loading',
        'ytaf-ryd-show-native',
        'ytaf-ryd-show-count'
    );

    button.classList.add(`ytaf-ryd-${state}`);
}

function clearCountSpan(label) {
    if (!label) return;

    const countSpan = label.querySelector('.ytaf-ryd-count-span');
    if (countSpan?.parentElement) {
        countSpan.parentElement.removeChild(countSpan);
    }
}

function ensureCountSpan(label, count) {
    let countSpan = label.querySelector('.ytaf-ryd-count-span');

    if (!countSpan) {
        countSpan = document.createElement('span');
        countSpan.className = 'ytaf-ryd-count-span';
        countSpan.setAttribute('data-ytaf-ryd-count-span', 'true');
    }

    if (label.firstChild !== countSpan) {
        label.insertBefore(countSpan, label.firstChild);
    }

    if (countSpan.textContent !== count) {
        countSpan.textContent = count;
    }

    return countSpan;
}

function findDescriptionPanel() {
    const panels = Array.from(document.querySelectorAll(DESCRIPTION_SELECTORS.panel));
    return panels.find((panel) => panel.querySelector(DESCRIPTION_SELECTORS.compactContainer)) ||
        panels.find((panel) => panel.querySelector(DESCRIPTION_SELECTORS.standardContainer)) ||
        null;
}

function classNameFromSelector(selector) {
    return selector && selector[0] === '.' ? selector.substring(1) : '';
}

function setReturnYouTubeDislikeCssActive(active) {
    const root = document.documentElement || document.body;
    if (!root) return;

    if (active) {
        root.classList.add('ytaf-ryd-active');
    } else {
        root.classList.remove('ytaf-ryd-active');
    }
}

class ReturnYouTubeDislike {
    destroyed = false;
    videoID = null;
    dislikes = 'n/a';
    votesLoaded = false;
    fetchStatus = 'idle';
    fetchError = '';
    lastStatus = 'n/a';
    lastBody = '';
    votesRequest = null;
    dislikeButton = null;
    dislikeButtonObserver = null;
    domObserver = null;
    globalActivateHandler = null;
    retryTimers = [];
    refreshTimer = null;
    domRefreshTimer = null;
    activateRefreshTimer = null;
    isUpdatingButton = false;
    optimisticDisliked = false;
    lastLocalToggleAt = 0;
    descriptionStatus = 'idle';
    descriptionError = '';
    labelTypography = null;

    init(videoID) {
        this.destroyed = false;
        setReturnYouTubeDislikeCssActive(true);
        this.videoID = videoID;
        this.votesLoaded = false;
        this.dislikes = 'n/a';
        this.fetchStatus = 'idle';
        this.fetchError = '';
        this.lastStatus = 'n/a';
        this.lastBody = '';
        this.labelTypography = null;

        this.globalActivateHandler = (evt) => this.handleGlobalActivate(evt);
        document.addEventListener('keydown', this.globalActivateHandler, true);
        document.addEventListener('click', this.globalActivateHandler, true);

        this.fetchVotes();
        this.observePageChanges();
        this.scheduleInitialRefreshes();
    }

    fetchVotes() {
        if (this.destroyed || !this.videoID) return;

        if (this.votesRequest) {
            try {
                this.votesRequest.abort?.();
            } catch (err) {
                // Ignore abort errors on superseded requests.
            }
            this.votesRequest = null;
        }

        this.votesLoaded = false;
        this.dislikes = 'n/a';
        this.fetchStatus = 'fetching';
        this.fetchError = '';
        this.lastStatus = 'n/a';
        this.lastBody = '';

        const url = `${RYD_API}?videoId=${encodeURIComponent(this.videoID)}`;
        this.votesRequest = requestJSON(
            url,
            8000,
            (results, status = 200, body = '') => {
                this.votesRequest = null;
                if (this.destroyed) return;
                this.votesLoaded = true;
                this.fetchStatus = 'votes-loaded';
                this.fetchError = '';
                this.lastStatus = status;
                this.lastBody = String(body || '').substring(0, 180);
                this.dislikes = Number.isFinite(Number(results.dislikes))
                    ? Number(results.dislikes)
                    : 'n/a';
                this.refresh();
                this.scheduleRefresh(400);
            },
            (err, status = 'n/a', body = '') => {
                this.votesRequest = null;
                if (this.destroyed) return;
                this.votesLoaded = true;
                this.fetchStatus = 'fetch-error';
                this.fetchError = err?.message || String(err);
                this.lastStatus = status;
                this.lastBody = String(body || '').substring(0, 180);
                this.dislikes = 'n/a';
                this.refresh();
            }
        );
    }

    scheduleInitialRefreshes() {
        if (this.destroyed) return;
        this.clearRetryTimers();
        BUTTON_RETRY_DELAYS.forEach((delay) => {
            this.retryTimers.push(setTimeout(() => {
                if (!this.destroyed) this.refresh();
            }, delay));
        });
    }

    clearRetryTimers() {
        this.retryTimers.forEach((timer) => clearTimeout(timer));
        this.retryTimers = [];
    }

    scheduleRefresh(delay) {
        if (this.destroyed) return;
        if (this.refreshTimer) clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(() => {
            this.refreshTimer = null;
            if (this.destroyed) return;
            this.refresh();
        }, delay);
    }

    observePageChanges() {
        if (this.destroyed || this.domObserver || !document.body) return;

        this.domObserver = new MutationObserver(() => {
            if (this.destroyed || this.domRefreshTimer) return;

            this.domRefreshTimer = setTimeout(() => {
                this.domRefreshTimer = null;
                if (this.destroyed) return;
                this.refresh();
            }, 250);
        });

        this.domObserver.observe(document.body, {
            childList: true,
            subtree: true
        });
    }

    refresh() {
        if (this.destroyed) return;
        this.updateDislikeButton();
        this.updateDescriptionDislikes();
    }

    updateDislikeButton() {
        if (this.destroyed) return;
        const button = this.dislikeButton && document.contains(this.dislikeButton)
            ? this.dislikeButton
            : findDislikeButton();

        if (!button) return;

        this.bindDislikeButton(button);
        this.applyDislikeCount();
    }

    bindDislikeButton(button) {
        if (this.destroyed || !button) return;
        if (this.dislikeButton === button && this.dislikeButtonObserver) return;

        if (this.dislikeButtonObserver) {
            this.dislikeButtonObserver.disconnect();
            this.dislikeButtonObserver = null;
        }

        this.dislikeButton = button;
        this.dislikeButtonObserver = new MutationObserver(() => {
            if (!this.destroyed) this.applyDislikeCount();
        });
        this.dislikeButtonObserver.observe(button, {
            childList: true,
            characterData: true,
            subtree: true
        });
    }

    applyDislikeCount() {
        if (this.destroyed || this.isUpdatingButton || !this.dislikeButton) return;

        const label = findDislikeLabel(this.dislikeButton);
        if (!label) return;

        const dislikeCount = Number(this.dislikes);
        const count = formatCount(dislikeCount);

        this.isUpdatingButton = true;
        try {
            if (!this.votesLoaded) {
                clearCountSpan(label);
                setButtonDisplayState(this.dislikeButton, 'loading');
                return;
            }

            if (!count || !Number.isFinite(dislikeCount) || dislikeCount <= 0) {
                clearCountSpan(label);
                setButtonDisplayState(this.dislikeButton, 'show-native');
                return;
            }

            const typography = resolveDislikeCountTypography({
                dislikeButton: this.dislikeButton,
                dislikeLabel: label,
                cachedTypography: this.labelTypography
            });
            if (typography) {
                this.labelTypography = typography;
            }

            const countSpan = ensureCountSpan(label, count);
            applyLabelTypography(countSpan, typography);
            setButtonDisplayState(this.dislikeButton, 'show-count');
        } finally {
            this.isUpdatingButton = false;
        }
    }

    handleGlobalActivate(evt) {
        if (this.destroyed) return;
        const menuOpen = document.querySelector('.ytaf-ui-container')?.style?.display !== 'none';
        const focusInsideMenu = menuOpen && (
            document.activeElement === document.querySelector('.ytaf-ui-container') ||
            document.querySelector('.ytaf-ui-container')?.contains(document.activeElement)
        );

        if (focusInsideMenu) {
            // Let the custom UI handle Enter/Space while it's open on TV
            return;
        }

        if (evt.type === 'keydown') {
            const keyCode = evt.keyCode || evt.which;
            if (keyCode !== 13 && keyCode !== 32) return;
        }

        const button = this.dislikeButton && document.contains(this.dislikeButton)
            ? this.dislikeButton
            : findDislikeButton();

        if (button) {
            this.bindDislikeButton(button);
            this.applyDislikeCount();

            const target = evt.type === 'keydown' ? document.activeElement : evt.target;
            if (target === button || button.contains(target)) {
                this.handleDislikeToggle();
            }
        }

        // The description panel is created after Enter/click. A delayed refresh is
        // cheaper than observing the whole document permanently.
        this.scheduleRefresh(250);
        if (this.activateRefreshTimer) {
            clearTimeout(this.activateRefreshTimer);
        }
        this.activateRefreshTimer = setTimeout(() => {
            this.activateRefreshTimer = null;
            if (this.destroyed) return;
            this.refresh();
        }, 900);
    }

    handleDislikeToggle() {
        if (this.destroyed) return;
        const now = Date.now();
        if (now - this.lastLocalToggleAt < 300) return;
        this.lastLocalToggleAt = now;

        const current = Number(this.dislikes);
        const base = Number.isFinite(current) ? current : 0;

        this.votesLoaded = true;
        this.optimisticDisliked = !this.optimisticDisliked;
        this.dislikes = Math.max(0, base + (this.optimisticDisliked ? 1 : -1));

        this.applyDislikeCount();
        this.updateDescriptionDislikes();
    }

    getDescriptionMode(panel) {
        const standardContainer = panel.querySelector(DESCRIPTION_SELECTORS.standardContainer);
        if (standardContainer) {
            return {
                container: standardContainer,
                factoidClass: DESCRIPTION_SELECTORS.stdFactoid,
                valueSelector: DESCRIPTION_SELECTORS.stdValue,
                labelSelector: DESCRIPTION_SELECTORS.stdLabel
            };
        }

        const compactContainer = panel.querySelector(DESCRIPTION_SELECTORS.compactContainer);
        if (compactContainer) {
            return {
                container: compactContainer,
                factoidClass: DESCRIPTION_SELECTORS.cptFactoid,
                valueSelector: DESCRIPTION_SELECTORS.cptValue,
                labelSelector: DESCRIPTION_SELECTORS.cptLabel
            };
        }

        return null;
    }

    findDescriptionLikesElement(mode) {
        const factoids = Array.from(mode.container.querySelectorAll(mode.factoidClass));
        return factoids.find((factoid) => {
            const label = factoid.getAttribute('aria-label') || '';
            const text = factoid.textContent || '';
            return /like|likes|gefällt/i.test(label) || /like|likes|gefällt/i.test(text);
        }) || mode.container.querySelector(`div[idomkey="factoid-0"]${mode.factoidClass}`);
    }

    createDescriptionDislikeElement(likesElement, mode) {
        const dislikeElement = document.createElement(likesElement.tagName || 'div');
        dislikeElement.id = 'ytaf-ryd-description-dislikes';
        dislikeElement.className = likesElement.className || classNameFromSelector(mode.factoidClass);
        dislikeElement.removeAttribute('idomkey');

        const sourceValue = likesElement.querySelector(mode.valueSelector);
        const sourceLabel = likesElement.querySelector(mode.labelSelector);

        const valueElement = document.createElement(sourceValue?.tagName || 'div');
        valueElement.className = sourceValue?.className || classNameFromSelector(mode.valueSelector);
        valueElement.setAttribute('data-ytaf-ryd-description-value', 'true');

        const labelElement = document.createElement(sourceLabel?.tagName || 'div');
        labelElement.className = sourceLabel?.className || classNameFromSelector(mode.labelSelector);
        labelElement.setAttribute('data-ytaf-ryd-description-label', 'true');
        labelElement.textContent = 'Dislikes';

        dislikeElement.appendChild(valueElement);
        dislikeElement.appendChild(labelElement);
        return dislikeElement;
    }

    updateDescriptionDislikes() {
        if (this.destroyed) return;
        const dislikeCount = Number(this.dislikes);
        if (!Number.isFinite(dislikeCount)) {
            this.descriptionStatus = 'waiting-for-votes';
            return;
        }

        const panel = findDescriptionPanel();
        if (!panel) {
            this.descriptionStatus = 'panel-missing';
            return;
        }

        const mode = this.getDescriptionMode(panel);
        if (!mode) {
            this.descriptionStatus = 'mode-missing';
            return;
        }

        let dislikeElement = document.getElementById('ytaf-ryd-description-dislikes');
        if (!dislikeElement || !mode.container.contains(dislikeElement)) {
            const likesElement = this.findDescriptionLikesElement(mode);
            if (!likesElement) {
                this.descriptionStatus = 'likes-missing';
                return;
            }

            dislikeElement = this.createDescriptionDislikeElement(likesElement, mode);
            try {
                if (likesElement.parentNode) {
                    likesElement.parentNode.insertBefore(dislikeElement, likesElement.nextSibling);
                } else {
                    mode.container.appendChild(dislikeElement);
                }
                this.descriptionStatus = 'inserted';
                this.descriptionError = '';
            } catch (err) {
                this.descriptionStatus = 'insert-failed';
                this.descriptionError = err?.message || String(err);
                return;
            }
            mode.container.classList.add('ytaf-ryd-ready');
        }

        const dislikeText = formatCount(dislikeCount);
        const valueElement = dislikeElement.querySelector('[data-ytaf-ryd-description-value="true"]');
        const labelElement = dislikeElement.querySelector('[data-ytaf-ryd-description-label="true"]');

        if (valueElement && valueElement.textContent !== dislikeText) {
            valueElement.textContent = dislikeText;
        }
        if (labelElement && labelElement.textContent !== 'Dislikes') {
            labelElement.textContent = 'Dislikes';
        }
        dislikeElement.setAttribute('aria-label', `${dislikeText} Dislikes`);
        this.descriptionStatus = 'updated';
    }

    getDescriptionDebugState() {
        const panels = Array.from(document.querySelectorAll(DESCRIPTION_SELECTORS.panel));
        const panel = findDescriptionPanel();
        const existingDislike = document.getElementById('ytaf-ryd-description-dislikes');

        if (!panel) {
            return {
                panels: panels.length,
                panel: 'not found',
                status: this.descriptionStatus,
                error: this.descriptionError,
                compact: document.querySelectorAll(DESCRIPTION_SELECTORS.compactContainer).length,
                standard: document.querySelectorAll(DESCRIPTION_SELECTORS.standardContainer).length,
                dislikeElement: existingDislike ? 'outside-panel' : 'missing'
            };
        }

        const mode = this.getDescriptionMode(panel);
        if (!mode) {
            return {
                panels: panels.length,
                panel: panel.tagName.toLowerCase(),
                mode: 'none',
                status: this.descriptionStatus,
                error: this.descriptionError,
                compact: panel.querySelectorAll(DESCRIPTION_SELECTORS.compactContainer).length,
                standard: panel.querySelectorAll(DESCRIPTION_SELECTORS.standardContainer).length,
                dislikeElement: existingDislike ? 'present' : 'missing'
            };
        }

        const factoids = Array.from(mode.container.querySelectorAll(mode.factoidClass));
        const likesElement = this.findDescriptionLikesElement(mode);
        const valueElement = existingDislike?.querySelector('[data-ytaf-ryd-description-value="true"]');
        const containerRect = mode.container.getBoundingClientRect?.();
        const dislikeRect = existingDislike?.getBoundingClientRect?.();

        return {
            panels: panels.length,
            panel: panel.tagName.toLowerCase(),
            mode: mode.factoidClass === DESCRIPTION_SELECTORS.cptFactoid ? 'compact' : 'standard',
            status: this.descriptionStatus,
            error: this.descriptionError,
            factoids: factoids.length,
            likes: likesElement ? 'found' : 'missing',
            dislikeElement: existingDislike && mode.container.contains(existingDislike) ? 'present' : 'missing',
            dislikeText: valueElement?.textContent || 'n/a',
            readyClass: mode.container.classList.contains('ytaf-ryd-ready') ? 'yes' : 'no',
            containerRect: containerRect
                ? `${Math.round(containerRect.left)},${Math.round(containerRect.top)} ${Math.round(containerRect.width)}x${Math.round(containerRect.height)}`
                : 'n/a',
            dislikeRect: dislikeRect
                ? `${Math.round(dislikeRect.left)},${Math.round(dislikeRect.top)} ${Math.round(dislikeRect.width)}x${Math.round(dislikeRect.height)}`
                : 'n/a'
        };
    }

    destroy() {
        this.destroyed = true;
        setReturnYouTubeDislikeCssActive(false);
        this.clearRetryTimers();

        if (this.votesRequest) {
            try {
                this.votesRequest.abort?.();
            } catch (err) {
                // Some Cobalt XHR implementations throw if aborting a blocked request.
            }
            this.votesRequest = null;
        }

        if (this.refreshTimer) {
            clearTimeout(this.refreshTimer);
            this.refreshTimer = null;
        }

        if (this.domRefreshTimer) {
            clearTimeout(this.domRefreshTimer);
            this.domRefreshTimer = null;
        }

        if (this.activateRefreshTimer) {
            clearTimeout(this.activateRefreshTimer);
            this.activateRefreshTimer = null;
        }

        if (this.globalActivateHandler) {
            document.removeEventListener('keydown', this.globalActivateHandler, true);
            document.removeEventListener('click', this.globalActivateHandler, true);
            this.globalActivateHandler = null;
        }

        if (this.domObserver) {
            this.domObserver.disconnect();
            this.domObserver = null;
        }

        if (this.dislikeButtonObserver) {
            this.dislikeButtonObserver.disconnect();
            this.dislikeButtonObserver = null;
        }

        const descriptionDislikes = document.getElementById('ytaf-ryd-description-dislikes');
        if (descriptionDislikes?.parentElement) {
            descriptionDislikes.parentElement.removeChild(descriptionDislikes);
        }

        if (this.dislikeButton) {
            this.dislikeButton.classList.remove(
                'ytaf-ryd-loading',
                'ytaf-ryd-show-native',
                'ytaf-ryd-show-count'
            );
        }

        this.dislikeButton = null;
        this.labelTypography = null;
    }
}

function loadReturnYouTubeDislikeForCurrentVideo() {
    const videoID = getVideoIDFromLocation();
    if (!videoID || !configRead('enableReturnYouTubeDislike')) {
        if (window.returnYoutubeDislike) {
            window.returnYoutubeDislike.destroy();
            window.returnYoutubeDislike = null;
        }
        return;
    }

    if (window.returnYoutubeDislike && window.returnYoutubeDislike.videoID === videoID) {
        window.returnYoutubeDislike.scheduleRefresh?.(0);
        return;
    }

    if (window.returnYoutubeDislike) {
        window.returnYoutubeDislike.destroy();
    }

    window.returnYoutubeDislike = new ReturnYouTubeDislike();
    window.returnYoutubeDislike.init(videoID);
}

let initTimeout = null;

function scheduleLoadReturnYouTubeDislike() {
    if (initTimeout) clearTimeout(initTimeout);
    initTimeout = setTimeout(loadReturnYouTubeDislikeForCurrentVideo, 150);
}

export function userScriptStartReturnYouTubeDislike() {
    window.returnYoutubeDislike = window.returnYoutubeDislike || null;
    window.addEventListener('hashchange', scheduleLoadReturnYouTubeDislike, false);

    if (!window.__ytafReturnYouTubeDislikeConfigListenerStarted) {
        window.__ytafReturnYouTubeDislikeConfigListenerStarted = true;
        document.addEventListener(
            'ytaf-config-changed',
            (evt) => {
                if (evt?.detail?.key !== 'enableReturnYouTubeDislike') return;
                scheduleLoadReturnYouTubeDislike();
            },
            true
        );
    }

    if (document.readyState === 'loading') {
        window.addEventListener('load', () => setTimeout(scheduleLoadReturnYouTubeDislike, 500), { once: true });
    } else {
        setTimeout(scheduleLoadReturnYouTubeDislike, 500);
    }
}
