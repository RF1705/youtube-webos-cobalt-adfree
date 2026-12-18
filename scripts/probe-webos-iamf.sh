#!/bin/sh
# Read-only probe for issue #133. Run on a real webOS TV via SSH.
# An IAMF mention is evidence to investigate, not proof of native passthrough.
set -u
export LC_ALL=C

printf '%s\n' '=== webOS firmware ==='
if command -v luna-send >/dev/null 2>&1; then
  luna-send -n 1 luna://com.webos.service.tv.systemproperty/getSystemInfo '{"keys":["modelName","firmwareVersion","sdkVersion"]}' 2>/dev/null || :
fi
for f in /etc/os-release /etc/webos-release; do
  [ -r "$f" ] && cat "$f"
done

printf '\n%s\n' '=== Media codec capability files ==='
found=0
for d in /etc/umediaserver /etc/gstreamer-1.0 /etc/media; do
  [ -d "$d" ] || continue
  for f in "$d"/*codec* "$d"/*capabilit* "$d"/*decoder*; do
    [ -f "$f" ] && [ -r "$f" ] || continue
    found=1
    printf '\n--- %s ---\n' "$f"
    grep -inE 'iamf|iacb|eclipsa|AC3 PLUS|EAC3|EC-3' "$f" | cut -c 1-400 | head -n 60 || :
  done
done
[ "$found" -eq 1 ] || printf '%s\n' 'No readable candidate codec capability files.'

printf '\n%s\n' '=== Native player and codec library strings ==='
if command -v strings >/dev/null 2>&1; then
  for d in /usr/lib /usr/lib64 /lib /lib64 /usr/lib/gstreamer-1.0 /usr/lib64/gstreamer-1.0; do
    [ -d "$d" ] || continue
    for f in "$d"/libplayerAPIs.so* "$d"/lib*starfish*.so* "$d"/lib*cbe*.so* "$d"/lib*iamf*.so* "$d"/lib*IAMF*.so* "$d"/libgst*iamf*.so* "$d"/lib*media*pipeline*.so* "$d"/libgst*decproxy*.so*; do
      [ -f "$f" ] && [ -r "$f" ] || continue
      # Skip symlinks to reduce duplicate results.
      [ -L "$f" ] && continue
      hits=$(strings "$f" 2>/dev/null | grep -iE 'iamf|iacb|eclipsa' | cut -c 1-400 | head -n 40)
      if [ -n "$hits" ]; then
        printf '\n--- %s ---\n%s\n' "$f" "$hits"
      fi
    done
  done
else
  printf '%s\n' 'strings unavailable; library inspection skipped.'
fi

printf '\n%s\n' '=== GStreamer IAMF elements (if available) ==='
if command -v gst-inspect-1.0 >/dev/null 2>&1; then
  # Disable registry updates; the probe must not change installed codecs.
  GST_REGISTRY_UPDATE=no gst-inspect-1.0 2>/dev/null | grep -iE 'iamf|eclipsa' | head -n 40 || :
else
  printf '%s\n' 'gst-inspect-1.0 unavailable.'
fi

printf '\n%s\n' 'Probe complete. Missing matches do not establish lack of support.'
