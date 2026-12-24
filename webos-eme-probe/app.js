(function () {
  "use strict";
  var button = document.getElementById("run");
  var output = document.getElementById("result");
  var video = document.getElementById("probe-video");
  button.focus();
  function log(message) {
    output.textContent += message + "\n";
    console.log("[DRM Probe] " + message);
  }
  button.addEventListener("click", function () {
    button.disabled = true;
    output.textContent = "";
    log("Secure context: " + (typeof window.isSecureContext === "boolean" ? window.isSecureContext : "unknown"));
    window.DrmProbe.runEmeTests(window.navigator, video, log, 8000).then(function () {
      return window.DrmProbe.runPlayReadyService(window, log, 8000);
    }).then(function () {
      log("Finished. Restart the app to run again.");
      output.focus();
    }).catch(function () {
      log("Probe error. Restart the app to run again.");
      output.focus();
    });
  });
})();
