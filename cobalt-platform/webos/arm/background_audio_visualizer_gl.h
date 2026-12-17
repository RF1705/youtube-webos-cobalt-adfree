#ifndef STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_VISUALIZER_GL_H_
#define STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_VISUALIZER_GL_H_

#include "background_audio_visualizer_mesh.h"

#include <EGL/egl.h>
#include <GLES2/gl2.h>

#include <cstddef>
#include <cstring>

namespace starboard {
namespace shared {
namespace webos {

// Only the display rasterizer thread may use this object. It shares the
// current Cobalt/Skia context and never allocates a fullscreen render target.
class BackgroundAudioVisualizerGl {
 public:
  using Mesh = BackgroundAudioVisualizerMesh;
  using Vertex = Mesh::Vertex;

  bool Draw(unsigned mode, const Mesh::Levels& levels, int width, int height,
            int sx, int sy, double seconds) {
    Mesh::Build(mode, levels, width, height, sx, sy, seconds, &vertices_);
    if (vertices_.empty()) return true;
    if (vertices_.size() > Mesh::kMaxVertices || !Initialize()) return false;
    bool ok = false;
    {
      State state(bind_vao_);
      if (bind_vao_) bind_vao_(vao_);
      glBindBuffer(GL_ARRAY_BUFFER, buffer_);
      const GLsizeiptr bytes = static_cast<GLsizeiptr>(vertices_.size() * sizeof(Vertex));
      glBufferData(GL_ARRAY_BUFFER, bytes, vertices_.data(), GL_STREAM_DRAW);
      GLint allocated = 0;
      glGetBufferParameteriv(GL_ARRAY_BUFFER, GL_BUFFER_SIZE, &allocated);
      if (allocated != bytes) return false;

      glUseProgram(program_);
      glViewport(0, 0, width, height);
      glDisable(GL_SCISSOR_TEST);
      glDisable(GL_DEPTH_TEST);
      glDisable(GL_STENCIL_TEST);
      glDisable(GL_CULL_FACE);
      glDisable(GL_SAMPLE_ALPHA_TO_COVERAGE);
      glDisable(GL_SAMPLE_COVERAGE);
      glEnable(GL_BLEND);
      glBlendEquationSeparate(GL_FUNC_ADD, GL_FUNC_ADD);
      glBlendFuncSeparate(GL_ONE, GL_ONE_MINUS_SRC_ALPHA,
                          GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
      const GLint sizes[] = {2, 2, 4, 4};
      const std::size_t offsets[] = {offsetof(Vertex, x), offsetof(Vertex, u),
                                    offsetof(Vertex, hx), offsetof(Vertex, r)};
      for (GLuint i = 0; i < 4; ++i) {
        glEnableVertexAttribArray(i);
        glVertexAttribPointer(i, sizes[i], GL_FLOAT, GL_FALSE, sizeof(Vertex),
                              reinterpret_cast<const void*>(offsets[i]));
      }
      glDrawArrays(mode == Mesh::Geometry::kWave ? GL_TRIANGLE_STRIP : GL_TRIANGLES,
                   0, static_cast<GLsizei>(vertices_.size()));
      ok = glGetError() == GL_NO_ERROR;
    }
    if (glGetError() != GL_NO_ERROR) ok = false;
    if (!ok) failed_ = true;
    return ok;
  }

 private:
  using BindVao = void (*)(GLuint);
  using GenVao = void (*)(GLsizei, GLuint*);
  enum : GLenum { kVertexArrayBinding = 0x85B5 };

  struct Attribute {
    GLint enabled, size, type, normalized, stride, buffer;
    void* pointer;
  };
  struct State {
    explicit State(BindVao bind) : bind_vao(bind) {
      glGetIntegerv(GL_CURRENT_PROGRAM, &program);
      glGetIntegerv(GL_ARRAY_BUFFER_BINDING, &buffer);
      glGetIntegerv(GL_VIEWPORT, viewport);
      glGetIntegerv(GL_BLEND_SRC_RGB, &src_rgb);
      glGetIntegerv(GL_BLEND_DST_RGB, &dst_rgb);
      glGetIntegerv(GL_BLEND_SRC_ALPHA, &src_alpha);
      glGetIntegerv(GL_BLEND_DST_ALPHA, &dst_alpha);
      glGetIntegerv(GL_BLEND_EQUATION_RGB, &eq_rgb);
      glGetIntegerv(GL_BLEND_EQUATION_ALPHA, &eq_alpha);
      for (unsigned i = 0; i < 7; ++i) enabled[i] = glIsEnabled(Capability(i));
      if (bind_vao) {
        glGetIntegerv(kVertexArrayBinding, &vao);
      } else {
        for (GLuint i = 0; i < 4; ++i) {
          auto& a = attribs[i];
          glGetVertexAttribiv(i, GL_VERTEX_ATTRIB_ARRAY_ENABLED, &a.enabled);
          glGetVertexAttribiv(i, GL_VERTEX_ATTRIB_ARRAY_SIZE, &a.size);
          glGetVertexAttribiv(i, GL_VERTEX_ATTRIB_ARRAY_TYPE, &a.type);
          glGetVertexAttribiv(i, GL_VERTEX_ATTRIB_ARRAY_NORMALIZED, &a.normalized);
          glGetVertexAttribiv(i, GL_VERTEX_ATTRIB_ARRAY_STRIDE, &a.stride);
          glGetVertexAttribiv(i, GL_VERTEX_ATTRIB_ARRAY_BUFFER_BINDING, &a.buffer);
          glGetVertexAttribPointerv(i, GL_VERTEX_ATTRIB_ARRAY_POINTER, &a.pointer);
        }
      }
    }

    ~State() {
      if (bind_vao) {
        bind_vao(static_cast<GLuint>(vao));
      } else {
        for (GLuint i = 0; i < 4; ++i) {
          const auto& a = attribs[i];
          glBindBuffer(GL_ARRAY_BUFFER, static_cast<GLuint>(a.buffer));
          glVertexAttribPointer(i, a.size, static_cast<GLenum>(a.type),
                                static_cast<GLboolean>(a.normalized),
                                a.stride, a.pointer);
          if (a.enabled) glEnableVertexAttribArray(i);
          else glDisableVertexAttribArray(i);
        }
      }
      glBindBuffer(GL_ARRAY_BUFFER, static_cast<GLuint>(buffer));
      glUseProgram(static_cast<GLuint>(program));
      glViewport(viewport[0], viewport[1], viewport[2], viewport[3]);
      glBlendEquationSeparate(eq_rgb, eq_alpha);
      glBlendFuncSeparate(src_rgb, dst_rgb, src_alpha, dst_alpha);
      for (unsigned i = 0; i < 7; ++i) {
        if (enabled[i]) glEnable(Capability(i));
        else glDisable(Capability(i));
      }
    }

    static GLenum Capability(unsigned i) {
      const GLenum caps[] = {GL_SCISSOR_TEST, GL_DEPTH_TEST, GL_STENCIL_TEST,
                             GL_CULL_FACE, GL_SAMPLE_ALPHA_TO_COVERAGE,
                             GL_SAMPLE_COVERAGE, GL_BLEND};
      return caps[i];
    }
    BindVao bind_vao;
    GLint program, buffer, viewport[4], src_rgb, dst_rgb, src_alpha, dst_alpha,
          eq_rgb, eq_alpha, vao = 0;
    Attribute attribs[4];
    GLboolean enabled[7];
  };

  static GLuint Compile(GLenum type, const char* text) {
    const GLuint shader = glCreateShader(type);
    if (!shader) return 0;
    glShaderSource(shader, 1, &text, nullptr);
    glCompileShader(shader);
    GLint ok = 0;
    glGetShaderiv(shader, GL_COMPILE_STATUS, &ok);
    if (ok) return shader;
    glDeleteShader(shader);
    return 0;
  }

  static GLuint Program() {
    // GLSL ES 1.00: no derivatives, MSAA, texture or fragment-highp requirement.
    const char* vs = R"(
      attribute vec2 a_position;
      attribute vec2 a_local;
      attribute vec4 a_shape;
      attribute vec4 a_color;
      varying mediump vec2 v_local;
      varying mediump vec4 v_shape;
      varying mediump vec4 v_color;
      void main() {
        gl_Position = vec4(a_position, 0.0, 1.0);
        v_local = a_local;
        v_shape = a_shape;
        v_color = a_color;
      }
    )";
    const char* fs = R"(
      precision mediump float;
      varying mediump vec2 v_local;
      varying mediump vec4 v_shape;
      varying mediump vec4 v_color;
      void main() {
        float a = v_color.a;
        float shade = 1.0;
        if (v_shape.z >= 0.0) {
          // Rounded-box signed distance, also a circle when hx=hy=radius.
          vec2 q = abs(v_local) - v_shape.xy + vec2(v_shape.z);
          float d = length(max(q, vec2(0.0))) +
                    min(max(q.x, q.y), 0.0) - v_shape.z;
          float core = 1.0 - smoothstep(-0.75, 0.75, d);
          float halo = 0.14 * (1.0 - smoothstep(0.0, v_shape.w, d));
          a *= core + (1.0 - core) * halo;
          shade = 0.80 + 0.20 * clamp(0.5 + 0.5 * v_local.y /
                                     max(v_shape.y, 1.0), 0.0, 1.0);
        }
        // Premultiplied color over an opaque black framebuffer.
        gl_FragColor = vec4(v_color.rgb * shade * a, a);
      }
    )";
    const GLuint vertex = Compile(GL_VERTEX_SHADER, vs);
    const GLuint fragment = Compile(GL_FRAGMENT_SHADER, fs);
    if (!vertex || !fragment) {
      if (vertex) glDeleteShader(vertex);
      if (fragment) glDeleteShader(fragment);
      return 0;
    }
    const GLuint program = glCreateProgram();
    if (program) {
      glAttachShader(program, vertex);
      glAttachShader(program, fragment);
      glBindAttribLocation(program, 0, "a_position");
      glBindAttribLocation(program, 1, "a_local");
      glBindAttribLocation(program, 2, "a_shape");
      glBindAttribLocation(program, 3, "a_color");
      glLinkProgram(program);
    }
    glDeleteShader(vertex);
    glDeleteShader(fragment);
    GLint linked = 0;
    if (program) glGetProgramiv(program, GL_LINK_STATUS, &linked);
    if (linked) return program;
    if (program) glDeleteProgram(program);
    return 0;
  }

  static bool HasExtension(const char* extensions, const char* extension) {
    if (!extensions) return false;
    const std::size_t n = std::strlen(extension);
    const char* p = extensions;
    while ((p = std::strstr(p, extension))) {
      if ((p == extensions || p[-1] == ' ') && (p[n] == ' ' || p[n] == '\0'))
        return true;
      p += n;
    }
    return false;
  }

  bool Initialize() {
    const EGLContext current = eglGetCurrentContext();
    if (current == EGL_NO_CONTEXT) return false;
    if (current != context_) {
      // GL names belong to their original context. Never delete or reuse
      // them in a different context after a surface/context recreation.
      context_ = current;
      program_ = buffer_ = vao_ = 0;
      bind_vao_ = nullptr;
      failed_ = false;
    }
    if (failed_) return false;
    if (program_ && glIsProgram(program_) && glIsBuffer(buffer_)) return true;
    if (program_ || buffer_) {
      // A context may be destroyed/recreated with the same handle.
      program_ = buffer_ = vao_ = 0;
      bind_vao_ = nullptr;
    }
    program_ = Program();
    if (!program_) { failed_ = true; return false; }
    glGenBuffers(1, &buffer_);
    if (!buffer_) { failed_ = true; return false; }

    const char* version = reinterpret_cast<const char*>(glGetString(GL_VERSION));
    const bool es3 = version && std::strstr(version, "OpenGL ES 3.");
    const bool oes_vao = !es3 && HasExtension(
        reinterpret_cast<const char*>(glGetString(GL_EXTENSIONS)),
        "GL_OES_vertex_array_object");
    if (es3 || oes_vao) {
      auto gen = reinterpret_cast<GenVao>(
          eglGetProcAddress(es3 ? "glGenVertexArrays" : "glGenVertexArraysOES"));
      bind_vao_ = reinterpret_cast<BindVao>(
          eglGetProcAddress(es3 ? "glBindVertexArray" : "glBindVertexArrayOES"));
      if (gen && bind_vao_) gen(1, &vao_);
      if (!vao_) bind_vao_ = nullptr;
      // GLES3 may have integer/instanced attributes in Skia's current VAO.
      // Never edit that VAO; fall back rather than losing its state.
      if (es3 && !bind_vao_) { failed_ = true; return false; }
    }
    return true;
  }

  EGLContext context_ = EGL_NO_CONTEXT;
  GLuint program_ = 0, buffer_ = 0, vao_ = 0;
  BindVao bind_vao_ = nullptr;
  bool failed_ = false;
  std::vector<Vertex> vertices_;
};

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif
