#!/usr/bin/env python3
"""Idempotently integrate the webOS-only visualizer into Cobalt 23.lts.6."""
from pathlib import Path
import sys

root = Path(sys.argv[1])

def patch(path, replacements):
    target = root / path
    original = target.read_text()
    content = original
    for before, after in replacements:
        if after in content:
            continue
        if content.count(before) != 1:
            raise RuntimeError(f"Unexpected Cobalt renderer source: {target}: {before!r}")
        content = content.replace(before, after, 1)
    if content != original:
        target.write_text(content)

patch("cobalt/renderer/backend/egl/graphics_context.cc", [
    ('#include "starboard/configuration.h"\n',
     '#include "starboard/configuration.h"\n'
     '#if defined(STARBOARD_WEBOS)\n'
     'extern "C" bool SbWebOSDrawBackgroundAudio(int width, int height);\n'
     '#endif\n'),
    ('    EGL_CALL_SIMPLE(eglSwapBuffers(display_, surface->GetSurface()));',
     '#if defined(STARBOARD_WEBOS)\n'
     '    const bool background_audio_drawn = surface->IsWindowRenderTarget() &&\n'
     '        SbWebOSDrawBackgroundAudio(surface->GetSize().width(),\n'
     '                                  surface->GetSize().height());\n'
     '#endif\n'
     '    EGL_CALL_SIMPLE(eglSwapBuffers(display_, surface->GetSurface()));'),
    ('  } else {\n    surface->set_cleared_on_swap(false);\n  }\n}',
     '  } else {\n    surface->set_cleared_on_swap(false);\n  }\n'
     '#if defined(STARBOARD_WEBOS)\n'
     '  // The overlay overwrote the app framebuffer. Do not reuse its pixels\n'
     '  // for partial redraws, especially on the first frame after exit.\n'
     '  // (The flag is set in the window swap branch below.)\n'
     '#endif\n}'),
    ('      return;\n    }\n  }\n\n  surface->increment_swap_count();',
     '      return;\n    }\n'
     '#if defined(STARBOARD_WEBOS)\n'
     '    if (background_audio_drawn) {\n'
     '      surface->increment_swap_count();\n'
     '      surface->set_cleared_on_swap(true);\n'
     '      return;\n'
     '    }\n'
     '#endif\n'
     '  }\n\n  surface->increment_swap_count();')
])

patch("cobalt/renderer/pipeline.cc", [
    ('#include "starboard/system.h"\n',
     '#include "starboard/system.h"\n'
     '#if defined(STARBOARD_WEBOS)\n'
     'extern "C" bool SbWebOSBackgroundAudioNeedsFrame();\n'
     '#endif\n'),
    ('      submit_even_if_render_tree_is_unchanged_ || fps_overlay_update_pending_;',
     '      submit_even_if_render_tree_is_unchanged_ || fps_overlay_update_pending_;\n'
     '#if defined(STARBOARD_WEBOS)\n'
     '  if (SbWebOSBackgroundAudioNeedsFrame()) force_rasterize = true;\n'
     '#endif')
])
