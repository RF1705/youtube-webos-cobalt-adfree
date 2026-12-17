#include "background_audio_visualizer_gl.h"

#include <algorithm>
#include <cassert>
#include <cstdint>
#include <vector>

using starboard::shared::webos::BackgroundAudioVisualizerGl;
using Mesh = BackgroundAudioVisualizerGl::Mesh;

int main() {
  const EGLDisplay display = eglGetDisplay(EGL_DEFAULT_DISPLAY);
  assert(display != EGL_NO_DISPLAY);
  assert(eglInitialize(display, nullptr, nullptr));
  assert(eglBindAPI(EGL_OPENGL_ES_API));
  const EGLint config_attrs[] = {
      EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT,
      EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8,
      EGL_NONE};
  EGLConfig config;
  EGLint count = 0;
  assert(eglChooseConfig(display, config_attrs, &config, 1, &count) && count == 1);
  constexpr int w = 640, h = 360;
  const EGLint surface_attrs[] = {EGL_WIDTH, w, EGL_HEIGHT, h, EGL_NONE};
  const EGLSurface surface = eglCreatePbufferSurface(display, config, surface_attrs);
  assert(surface != EGL_NO_SURFACE);

  BackgroundAudioVisualizerGl renderer;
  Mesh::Levels loud{}, silence{};
  loud.fill(0.8f);
  // A contextless call must fail safely, then work after context creation.
  assert(!renderer.Draw(0, loud, w, h, 0, 0, 0));

  for (int iteration = 0; iteration < 2; ++iteration) {
    const EGLint context_attrs[] = {EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE};
    const EGLContext context = eglCreateContext(display, config, EGL_NO_CONTEXT,
                                                 context_attrs);
    assert(context != EGL_NO_CONTEXT);
    assert(eglMakeCurrent(display, surface, surface, context));
    GLuint original_buffer;
    glGenBuffers(1, &original_buffer);
    glBindBuffer(GL_ARRAY_BUFFER, original_buffer);
    const float dummy[8] = {};
    glBufferData(GL_ARRAY_BUFFER, sizeof(dummy), dummy, GL_STATIC_DRAW);
    glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, nullptr);
    glEnableVertexAttribArray(0);
    glViewport(3, 5, w - 10, h - 20);
    glBlendEquationSeparate(GL_FUNC_REVERSE_SUBTRACT, GL_FUNC_ADD);
    glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ZERO);
    glDisable(GL_BLEND);
    glEnable(GL_DEPTH_TEST);
    glEnable(GL_STENCIL_TEST);
    glEnable(GL_CULL_FACE);
    std::vector<uint8_t> pixels(w * h * 4);
    for (unsigned mode = 0; mode < Mesh::Geometry::kModeCount; ++mode) {
      for (const auto& levels : {silence, loud}) {
        glDisable(GL_SCISSOR_TEST);
        glClearColor(0, 0, 0, 1);
        glClear(GL_COLOR_BUFFER_BIT);
        glEnable(GL_SCISSOR_TEST);
        glScissor(0, 0, 1, 1);
        assert(renderer.Draw(mode, levels, w, h, 0, 0, 3));
        assert(glIsEnabled(GL_SCISSOR_TEST) && glIsEnabled(GL_DEPTH_TEST) &&
               glIsEnabled(GL_STENCIL_TEST) && glIsEnabled(GL_CULL_FACE));
        assert(!glIsEnabled(GL_BLEND));
        GLint v[4];
        glGetIntegerv(GL_VIEWPORT, v);
        assert(v[0] == 3 && v[1] == 5 && v[2] == w - 10 && v[3] == h - 20);
        glGetIntegerv(GL_ARRAY_BUFFER_BINDING, v);
        assert(static_cast<GLuint>(v[0]) == original_buffer);
        glGetVertexAttribiv(0, GL_VERTEX_ATTRIB_ARRAY_BUFFER_BINDING, v);
        assert(static_cast<GLuint>(v[0]) == original_buffer);
        glGetVertexAttribiv(0, GL_VERTEX_ATTRIB_ARRAY_ENABLED, v);
        assert(v[0]);
        glGetIntegerv(GL_BLEND_EQUATION_RGB, v);
        assert(v[0] == GL_FUNC_REVERSE_SUBTRACT);
        glReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, pixels.data());
        assert(glGetError() == GL_NO_ERROR);
        std::size_t lit = 0;
        for (std::size_t i = 0; i < pixels.size(); i += 4) {
          assert(pixels[i + 3] == 255);
          if (pixels[i] || pixels[i + 1] || pixels[i + 2]) ++lit;
        }
        assert(levels == silence ? lit == 0 : lit > 100);
      }
    }
    glDeleteBuffers(1, &original_buffer);
    assert(eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT));
    assert(eglDestroyContext(display, context));
  }
  assert(eglDestroySurface(display, surface));
  assert(eglTerminate(display));
}
