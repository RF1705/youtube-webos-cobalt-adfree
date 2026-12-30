import { installAiSList } from './aislist.mjs';
import { installVideoQueue } from './video-queue.mjs';
import { queueText } from './languages/queue.mjs';
import { rememberChannel } from './sponsorblock-policy.mjs';
import { installMediaDiagnostics } from './media-diagnostics.mjs';
import { installDeArrowPreload } from './dearrow-preload.js';
import { installOriginalTitlesPreload } from './original-titles-responses.mjs';
import { installSubtitleTranslatePreload } from './subtitle-translate.mjs';
import { configRead } from './config.js';
import { applyNonDolbyGain, NON_DOLBY_GAIN_KEY } from './non-dolby-gain.mjs';
import { installPlaybackSpeedCapabilities } from './playback-speed-capabilities.mjs';
import {
  DISABLE_AV1_CONFIG_KEY,
  installAv1Capabilities
} from './av1-capabilities.mjs';
import {
  MUTE_STARTUP_SOUND_CONFIG_KEY,
  installStartupSoundBlocker,
  readStoredMuteStartupSound
} from './startup-sound-blocker.mjs';
import { installDeepLinkHook } from './deep-link-hook.mjs';
import { installCastDeviceInfo } from './cast-device-info.mjs';
import { stripYouTubeAds, stripAdditionalYouTubeAds } from './ad-response-filter.mjs';
import { stripSponsoredQrCodePopups } from './sponsored-qr-code-block.mjs';
import {
  HIDE_ENDSCREEN_CARDS_CONFIG_KEY,
  stripEndscreenCards
} from './endscreen-cards-block.mjs';
import {
  isBrowseResponse,
  isGuideResponse,
  stripShortsFromBrowseResponse
} from './shorts-response-filter.mjs';

applyNonDolbyGain(window, configRead(NON_DOLBY_GAIN_KEY));
installPlaybackSpeedCapabilities(window);
installAv1Capabilities(window, () =>
  Boolean(configRead(DISABLE_AV1_CONFIG_KEY))
);
installStartupSoundBlocker(window, () => {
  const stored = readStoredMuteStartupSound(window);
  if (typeof stored === 'boolean') {
    return stored;
  }
  return Boolean(configRead(MUTE_STARTUP_SOUND_CONFIG_KEY));
});
installDeepLinkHook(window);
installDeArrowPreload();
installOriginalTitlesPreload(window, configRead);
installSubtitleTranslatePreload(window, configRead);
try {
  installVideoQueue(window, queueText);
} catch (error) {
  console.warn('[ytaf queue] Could not initialize', error);
}

if (window.addEventListener && window.setInterval) installAiSList(window, configRead);

if (!window.__ytafPreloadExecuted) {
  window.__ytafPreloadExecuted = true;
  if (window.XMLHttpRequest) installCastDeviceInfo(window);
  const mediaDiagnostics = installMediaDiagnostics(window);

  if (!window.__ytafResponseFilterInstalled) {
    window.__ytafResponseFilterInstalled = true;

    const descriptor = Object.getOwnPropertyDescriptor(JSON, 'parse');
    const nativeParse = JSON.parse;
    const nativeStringify = JSON.stringify;
    let downstreamParse = nativeParse;
    let parsing = false;
    let originalGuideResponseJson = null;
    let guideApplyHandler = null;

    function findGuideApplyHandler(app) {
      if (!app) return 'no-instance';
      if (guideApplyHandler) {
        return (
          'success:' +
          guideApplyHandler.callerName +
          '->' +
          guideApplyHandler.name
        );
      }

      const candidates = [];
      const seenTargets = new Set();
      const seenFunctions = new Set();
      let owner = app;
      let depth = 0;

      while (owner && owner !== Object.prototype && depth < 5) {
        Object.getOwnPropertyNames(owner).forEach((callerName) => {
          if (callerName === 'constructor') return;

          let methodDescriptor;
          try {
            methodDescriptor = Object.getOwnPropertyDescriptor(owner, callerName);
          } catch (error) {
            return;
          }

          if (!methodDescriptor || typeof methodDescriptor.value !== 'function') {
            return;
          }

          const caller = methodDescriptor.value;
          if (seenFunctions.has(caller)) return;
          seenFunctions.add(caller);

          let source;
          try {
            source = Function.prototype.toString.call(caller);
          } catch (error) {
            return;
          }

          const targetNames = [];
          const dotCallPattern =
            /this\.([A-Za-z_$][\w$]*)\s*\(\s*\{\s*guideResponse\s*:/g;
          const bracketCallPattern =
            /this\[['"]([^'"]+)['"]\]\s*\(\s*\{\s*guideResponse\s*:/g;

          let match;
          while ((match = dotCallPattern.exec(source)) !== null) {
            targetNames.push(match[1]);
          }
          while ((match = bracketCallPattern.exec(source)) !== null) {
            targetNames.push(match[1]);
          }

          targetNames.forEach((targetName) => {
            let target;
            try {
              target = app[targetName];
            } catch (error) {
              return;
            }

            if (typeof target !== 'function' || seenTargets.has(target)) return;
            seenTargets.add(target);

            candidates.push({
              fn: target,
              name: targetName,
              callerName,
              depth,
              callerSourceLength: source.length
            });
          });
        });

        owner = Object.getPrototypeOf(owner);
        depth += 1;
      }

      if (candidates.length === 0) {
        return 'no-guide-handler';
      }

      candidates.sort((a, b) => {
        if (a.depth !== b.depth) return a.depth - b.depth;
        return a.callerSourceLength - b.callerSourceLength;
      });

      const best = candidates[0];
      const equallySpecific = candidates.filter(
        (candidate) =>
          candidate.depth === best.depth &&
          candidate.callerSourceLength === best.callerSourceLength
      );

      if (equallySpecific.length > 1) {
        return (
          'ambiguous-guide-handler:' +
          equallySpecific
            .slice(0, 6)
            .map(
              (candidate) =>
                candidate.callerName + '->' + candidate.name
            )
            .join(',')
        );
      }

      guideApplyHandler = best;

      return 'success:' + best.callerName + '->' + best.name;
    }

    function captureGuideResponse(value) {
      try {
        originalGuideResponseJson = nativeStringify.call(JSON, value);
      } catch (error) {
        console.warn('[ytaf preload] Failed to preserve guide response', error);
      }

      const appElement = document.querySelector('ytlr-app');
      const app = appElement && appElement.__instance;
      findGuideApplyHandler(app);
    }

    function applyGuideShortsState() {
      if (!originalGuideResponseJson) {
        return 'no-guide-cache';
      }

      const appElement = document.querySelector('ytlr-app');
      const app = appElement && appElement.__instance;
      if (!app) {
        return 'no-instance';
      }

      const discoveryResult = findGuideApplyHandler(app);
      if (!guideApplyHandler) {
        return discoveryResult;
      }

      let guideResponse;
      try {
        guideResponse = nativeParse.call(JSON, originalGuideResponseJson);
      } catch (error) {
        console.warn('[ytaf preload] Failed to restore guide response', error);
        return 'parse-error';
      }

      if (!configRead('enableShorts')) {
        stripShortsFromBrowseResponse(guideResponse);
      }
      if (configRead('enableAdBlock')) {
        stripAdditionalYouTubeAds(guideResponse);
        stripYouTubeAds(guideResponse);
      }
      try {
        window.__ytafVideoQueue?.filterResponse(guideResponse);
      } catch (error) {
        console.warn('[ytaf queue] Guide processing failed', error);
      }

      try {
        // The caller only identifies the target and its argument shape. It may
        // be a class constructor (e.g. Z/VUb), not a callable guide callback.
        guideApplyHandler.fn.call(app, { guideResponse });
      } catch (error) {
        console.error('[ytaf shorts] discovered guide apply path threw', error);
        return (
          'handler-threw:' +
          guideApplyHandler.callerName +
          '->' +
          guideApplyHandler.name
        );
      }

      return (
        'success:' +
        guideApplyHandler.callerName +
        '->' +
        guideApplyHandler.name
      );
    }

    window.__ytafApplyShortsState = applyGuideShortsState;

    const filteredResponses =
      typeof WeakSet === 'function' ? new WeakSet() : null;

    function filterParsedResponse(value) {
      if (!value || typeof value !== 'object') {
        return value;
      }

      if (filteredResponses && filteredResponses.has(value)) {
        return value;
      }

      try {
        const guideResponse = isGuideResponse(value);

        rememberChannel(window, value);
        if (window.__ytafAiFilter && configRead('enableAiSList') && isBrowseResponse(value)) {
          try { window.__ytafAiFilter(value); } catch { /* Leave other filters active. */ }
        }

        if (guideResponse) {
          captureGuideResponse(value);
        }

        if (
          !configRead('enableShorts') &&
          (isBrowseResponse(value) || guideResponse) &&
          stripShortsFromBrowseResponse(value)
        ) {
          console.log('[ytaf preload] Shorts blocker removed response entries');
        }

        if (configRead('enableAdBlock')) {
          // Remove full ad entries first, before removing ad-specific properties.
          const strippedEntries = stripAdditionalYouTubeAds(value);
          const strippedFields = stripYouTubeAds(value);
          if (strippedFields || strippedEntries) {
            console.log('[ytaf preload] Removed YouTube ads');
          }
        }
        if (configRead('enableSponsoredQrCodeBlock')) {
          stripSponsoredQrCodePopups(value);
        }
        if (
          Boolean(configRead(HIDE_ENDSCREEN_CARDS_CONFIG_KEY)) &&
          stripEndscreenCards(value)
        ) {
          console.log('[ytaf preload] Removed endscreen cards');
        }

        try {
          window.__ytafVideoQueue?.filterResponse(value);
        } catch (error) {
          console.warn('[ytaf queue] Response processing failed', error);
        }

        if (
          typeof window.__ytafDeArrowResponse === 'function' &&
          configRead('enableDeArrow')
        ) {
          try {
            window.__ytafDeArrowResponse(value);
          } catch (error) {
            console.warn('[DeArrow] response processing failed', error);
          }
        }

        if (
          typeof window.__ytafOriginalTitlesResponse === 'function' &&
          configRead('enableOriginalVideoTitles')
        ) {
          try {
            window.__ytafOriginalTitlesResponse(value);
          } catch (error) {
            console.warn(
              '[ytaf original-titles] response processing failed',
              error
            );
          }
        }

        if (typeof window.__ytafSubtitleTranslateResponse === 'function') {
          const subtitleTranslateLang = configRead('subtitleTranslateLang');
          if (subtitleTranslateLang && subtitleTranslateLang !== 'off') {
            try {
              window.__ytafSubtitleTranslateResponse(value);
            } catch (error) {
              console.warn(
                '[ytaf subtitle-translate] response processing failed',
                error
              );
            }
          }
        }

        if (filteredResponses) {
          filteredResponses.add(value);
        }
      } catch (error) {
        console.warn('[ytaf preload] Response filtering failed', error);
      }

      return value;
    }

    function filterInitialObject(candidate) {
      if (!candidate || typeof candidate !== 'object') {
        return candidate;
      }

      try {
        filterParsedResponse(candidate);
      } catch (error) {
        console.warn('[ytaf preload] Initial payload filtering failed', error);
      }
      return candidate;
    }

    function filterEarlyBrowsePayload(early) {
      if (!early || typeof early !== 'object') {
        return early;
      }

      try {
        const target =
          early.response && typeof early.response === 'object'
            ? early.response
            : early;
        filterParsedResponse(target);
      } catch (error) {
        console.warn('[ytaf preload] Early browse filtering failed', error);
      }
      return early;
    }

    function wrapPendingEarlyBrowse(candidate, observeOnly) {
      if (
        !candidate ||
        typeof candidate !== 'object' ||
        typeof candidate.then !== 'function'
      ) {
        return candidate;
      }

      try {
        if (observeOnly) {
          candidate.then(filterEarlyBrowsePayload, () => {});
          return candidate;
        }
        const wrapped = candidate.then(filterEarlyBrowsePayload);
        // Mark the derived promise handled so an ignored or already-caught
        // original promise cannot emit an unhandled rejection while consumers
        // awaiting window.pendingEarlyBrowse still observe the exact rejection.
        if (wrapped && typeof wrapped.then === 'function') {
          wrapped.then(undefined, () => {});
        }
        return wrapped;
      } catch (error) {
        console.warn('[ytaf preload] Failed to wrap pendingEarlyBrowse', error);
        return candidate;
      }
    }

    function installEarlyPropertyHook(propName, transform) {
      try {
        const propDescriptor = Object.getOwnPropertyDescriptor(
          window,
          propName
        );
        if (propDescriptor && propDescriptor.configurable === false) {
          if (window[propName] !== undefined) {
            transform(window[propName], true);
          }
          return;
        }

        const hasExistingAccessor = Boolean(
          propDescriptor &&
            (typeof propDescriptor.get === 'function' ||
              typeof propDescriptor.set === 'function')
        );

        if (hasExistingAccessor) {
          const existingGet = propDescriptor.get;
          const existingSet = propDescriptor.set;
          let cachedInput;
          let cachedOutput;

          Object.defineProperty(window, propName, {
            configurable: true,
            enumerable: propDescriptor.enumerable,
            get() {
              if (!existingGet) return undefined;
              const value = existingGet.call(this);
              if (value === cachedInput) {
                return cachedOutput;
              }
              cachedInput = value;
              cachedOutput = transform(value, false);
              return cachedOutput;
            },
            set(nextValue) {
              const transformed = transform(nextValue, false);
              cachedInput = transformed;
              cachedOutput = transformed;
              if (existingSet) {
                existingSet.call(this, transformed);
              }
            }
          });
          return;
        }

        const hasValue = Boolean(propDescriptor && 'value' in propDescriptor);
        let currentValue = hasValue
          ? transform(propDescriptor.value, false)
          : undefined;

        Object.defineProperty(window, propName, {
          configurable: true,
          enumerable: propDescriptor ? propDescriptor.enumerable : true,
          get() {
            return currentValue;
          },
          set(nextValue) {
            currentValue = transform(nextValue, false);
          }
        });
      } catch (error) {
        console.warn(
          '[ytaf preload] Failed to install hook for ' + propName,
          error
        );
      }
    }

    function ytafParse() {
      if (parsing) {
        return nativeParse.apply(this, arguments);
      }

      parsing = true;

      try {
        const value = downstreamParse.apply(this, arguments);
        if (mediaDiagnostics) {
          try {
            mediaDiagnostics.captureResponse(value);
          } catch (error) {
            console.warn('[ytaf preload] Media diagnostics failed', error);
          }
        }
        return filterParsedResponse(value);
      } finally {
        parsing = false;
      }
    }

    if (!descriptor || descriptor.configurable) {
      Object.defineProperty(JSON, 'parse', {
        configurable: true,
        enumerable: descriptor ? descriptor.enumerable : false,
        get() {
          return ytafParse;
        },
        set(parser) {
          if (typeof parser === 'function' && parser !== ytafParse) {
            downstreamParse = parser;
          }
        }
      });
    } else {
      JSON.parse = ytafParse;
    }

    installEarlyPropertyHook('pendingEarlyBrowse', wrapPendingEarlyBrowse);
    installEarlyPropertyHook('ytInitialData', filterInitialObject);
  }

  console.info('[ytaf preload] Early hooks installed');
}
