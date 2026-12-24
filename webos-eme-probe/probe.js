(function (root) {
  "use strict";

  var APP_ID = "com.rf1705.drmprobe";
  var DRM_URI = "luna://com.webos.service.drm/";
  var EME_CASES = [
    { label: "Widevine default", keySystem: "com.widevine.alpha" },
    { label: "Widevine HW_SECURE_ALL", keySystem: "com.widevine.alpha", robustness: "HW_SECURE_ALL" },
    { label: "Widevine HW_SECURE_DECODE", keySystem: "com.widevine.alpha", robustness: "HW_SECURE_DECODE" },
    { label: "PlayReady EME", keySystem: "com.microsoft.playready" }
  ];

  function statusError(error) {
    // Do not display vendor payloads, identifiers, URLs or license data.
    var name = error && error.name;
    return typeof name === "string" && /^[A-Za-z0-9_]{1,60}$/.test(name) ? name : "Error";
  }

  function timeout(promise, milliseconds) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        var e = new Error("test timeout");
        e.name = "TimeoutError";
        reject(e);
      }, milliseconds);
      Promise.resolve(promise).then(function (value) {
        clearTimeout(timer);
        resolve(value);
      }, function (error) {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  function configuration(test) {
    var video = { contentType: 'video/mp4; codecs="avc1.640028"' };
    if (test.robustness) video.robustness = test.robustness;
    return {
      initDataTypes: ["cenc"],
      audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }],
      videoCapabilities: [video],
      distinctiveIdentifier: "optional",
      persistentState: "optional",
      sessionTypes: ["temporary"]
    };
  }

  // This is a regular EME negotiation: the user agent and CDM retain the
  // security decision. No MediaKeySession, license or decrypt call is made.
  function runEmeTests(navigatorObject, video, log, milliseconds) {
    if (!navigatorObject || typeof navigatorObject.requestMediaKeySystemAccess !== "function") {
      log("EME API: unavailable");
      return Promise.resolve();
    }
    log("EME API: available");
    var stopped = false;
    return EME_CASES.reduce(function (chain, test) {
      return chain.then(function () {
        if (stopped) return;
        var stage = "requestMediaKeySystemAccess";
        return Promise.resolve().then(function () {
          return timeout(navigatorObject.requestMediaKeySystemAccess(test.keySystem, [configuration(test)]), milliseconds);
        }).then(function (access) {
          log(test.label + ": access accepted");
          stage = "createMediaKeys";
          return timeout(access.createMediaKeys(), milliseconds);
        }).then(function (keys) {
          log(test.label + ": MediaKeys created");
          stage = "setMediaKeys";
          return timeout(video.setMediaKeys(keys), milliseconds);
        }).then(function () {
          log(test.label + ": attached to video");
          stage = "detachMediaKeys";
          return timeout(video.setMediaKeys(null), milliseconds);
        }).catch(function (error) {
          var name = statusError(error);
          log(test.label + ": " + stage + " failed (" + name + ")");
          // Do not start another CDM while an earlier operation is still
          // pending, or after a failure that may leave MediaKeys attached.
          if (name === "TimeoutError" || stage === "setMediaKeys" || stage === "detachMediaKeys") {
            stopped = true;
            log("Further EME cases skipped; restart app for a fresh test.");
          }
        });
      });
    }, Promise.resolve());
  }

  function getServiceCaller(windowObject, milliseconds) {
    // Use the official library when provided. PalmServiceBridge is the
    // system's LS2 transport used by that library; the service still checks
    // the caller's own app identity and permissions.
    if (windowObject.webOS && windowObject.webOS.service &&
        typeof windowObject.webOS.service.request === "function") {
      return function (method, parameters) {
        return timeout(new Promise(function (resolve, reject) {
          try {
            windowObject.webOS.service.request(DRM_URI, {
              method: method, parameters: parameters,
              onSuccess: resolve, onFailure: resolve
            });
          } catch (error) { reject(error); }
        }), milliseconds);
      };
    }
    if (typeof windowObject.PalmServiceBridge !== "function") return null;
    return function (method, parameters) {
      return new Promise(function (resolve, reject) {
        var bridge;
        var timer;
        function finish(error, reply) {
          clearTimeout(timer);
          if (bridge) {
            try { bridge.cancel(); } catch (_) {}
          }
          if (error) reject(error); else resolve(reply);
        }
        try {
          bridge = new windowObject.PalmServiceBridge();
          bridge.onservicecallback = function (message) {
            try { finish(null, JSON.parse(message)); }
            catch (error) { finish(error); }
          };
          timer = setTimeout(function () {
            var e = new Error("service timeout");
            e.name = "TimeoutError";
            finish(e);
          }, milliseconds);
          bridge.call(DRM_URI + method, JSON.stringify(parameters));
        } catch (error) { finish(error); }
      });
    };
  }

  function replyCode(reply) {
    return reply && typeof reply.errorCode === "number" ?
      " (errorCode=" + reply.errorCode + ")" : "";
  }

  // Load/unload only, using the diagnostic app's own app ID. No DRM
  // message, license URL, tokens, session IDs or payloads are passed.
  function runPlayReadyService(windowObject, log, milliseconds) {
    var call = getServiceCaller(windowObject, milliseconds);
    if (!call) {
      log("PlayReady service: system bridge unavailable");
      return Promise.resolve();
    }
    var stage = "isLoaded";
    return call("isLoaded", { appId: APP_ID }).then(function (reply) {
      if (!reply || reply.returnValue !== true) {
        log("PlayReady service: isLoaded rejected" + replyCode(reply));
        return null;
      }
      if (reply.loadStatus === true) {
        log("PlayReady service: existing client; left untouched");
        return null;
      }
      stage = "load";
      return call("load", { drmType: "playready", appId: APP_ID });
    }).then(function (reply) {
      if (reply === null) return;
      if (!reply || reply.returnValue !== true || typeof reply.clientId !== "string" || !reply.clientId) {
        log("PlayReady service: load rejected" + replyCode(reply));
        return;
      }
      log("PlayReady service: load accepted");
      stage = "unload";
      return call("unload", { clientId: reply.clientId }).then(function (unloadReply) {
        log(unloadReply && unloadReply.returnValue === true ?
          "PlayReady service: unloaded" :
          "PlayReady service: unload failed" + replyCode(unloadReply));
      });
    }).catch(function (error) {
      log("PlayReady service: " + stage + " failed (" + statusError(error) + ")");
    });
  }

  var api = { runEmeTests: runEmeTests, runPlayReadyService: runPlayReadyService };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.DrmProbe = api;
})(this);
