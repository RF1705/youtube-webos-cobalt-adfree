# Upstream CDM interface declarations

The three headers in `include/media/cdm/` are verbatim from
[webOS OSE Chromium 108](https://github.com/webosose/chromium108/tree/431ed1c647b24f2337a5883e8011a0c4da73e710/src/media/cdm)
(commit 431ed1c647b24f2337a5883e8011a0c4da73e710). The LG extension is
licensed under Apache-2.0; Chromium's API and export header are under the
upstream BSD license. See LICENSE.apache-2.0 and LICENSE.chromium.

Only interface declarations are included, not any proprietary CDM binaries,
credentials or implementations. The LG CDM10 interface differs from the
standard desktop CDM10 interface; do not substitute the latter.
