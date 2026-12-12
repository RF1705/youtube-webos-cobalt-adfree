#!/usr/bin/env python3
"""Host tests for webOS SDL default cursor delegation."""
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[1]


class WebosSdlCursorTests(unittest.TestCase):
    def test_sdl_patch_delegates_default_arrow_cursor_to_lsm(self):
        patch_text = (
            ROOT / 'cobalt-platform/SDL-webOS-2.30.12-relaunch-sigcont.patch'
        ).read_text(encoding='utf-8')
        self.assertIn('diff --git a/src/video/wayland/SDL_waylandmouse.c', patch_text)
        self.assertIn(
            'if (!data->shm_data && data->system_cursor == SDL_SYSTEM_CURSOR_ARROW)',
            patch_text,
        )
        self.assertIn('wl_pointer_set_cursor(pointer, pointer_enter_serial,', patch_text)
        self.assertIn('data->surface, 255, 255);', patch_text)
        self.assertIn('wl_surface_commit(data->surface);', patch_text)

        build_script = (
            ROOT / 'scripts/build-sdl-webos-docker.sh'
        ).read_text(encoding='utf-8')
        self.assertIn("grep -Fq 'data->surface, 255, 255);'", build_script)

    def test_webos_cursor_delegation_branch_compiles_cleanly(self):
        c_harness = textwrap.dedent('''
            #include <assert.h>
            #include <stddef.h>
            #include <stdint.h>

            typedef enum {
                SDL_SYSTEM_CURSOR_ARROW = 0,
                SDL_SYSTEM_CURSOR_HAND = 11
            } SDL_SystemCursor;

            typedef enum { SDL_FALSE = 0, SDL_TRUE = 1 } SDL_bool;

            struct wl_pointer { int dummy; };
            struct wl_surface { int dummy; };

            typedef struct {
                struct wl_surface *surface;
                SDL_SystemCursor system_cursor;
                void *shm_data;
                int hot_x;
                int hot_y;
            } Wayland_CursorData;

            typedef struct {
                SDL_bool cursor_visible;
                SDL_bool relative_mode_override;
            } SDL_WaylandInput;

            static int g_set_cursor_calls = 0;
            static int g_commit_calls = 0;
            static int g_last_hot_x = -1;
            static int g_last_hot_y = -1;
            static int g_unlock_calls = 0;
            static int g_system_cursor_lookups = 0;

            static void wl_pointer_set_cursor(struct wl_pointer *pointer,
                                              uint32_t serial,
                                              struct wl_surface *surface,
                                              int32_t hot_x,
                                              int32_t hot_y) {
                (void)pointer;
                (void)serial;
                (void)surface;
                ++g_set_cursor_calls;
                g_last_hot_x = hot_x;
                g_last_hot_y = hot_y;
            }

            static void wl_surface_commit(struct wl_surface *surface) {
                (void)surface;
                ++g_commit_calls;
            }

            static void Wayland_input_unlock_pointer(SDL_WaylandInput *input) {
                (void)input;
                ++g_unlock_calls;
            }

            static int ShowCursorWebosPath(struct wl_pointer *pointer,
                                           uint32_t pointer_enter_serial,
                                           SDL_WaylandInput *input,
                                           Wayland_CursorData *data) {
                if (!data->shm_data && data->system_cursor == SDL_SYSTEM_CURSOR_ARROW) {
                    wl_pointer_set_cursor(pointer, pointer_enter_serial,
                                          data->surface, 255, 255);
                    wl_surface_commit(data->surface);

                    input->cursor_visible = SDL_TRUE;

                    if (input->relative_mode_override) {
                        Wayland_input_unlock_pointer(input);
                        input->relative_mode_override = SDL_FALSE;
                    }
                    return 0;
                }
                if (!data->shm_data) {
                    ++g_system_cursor_lookups;
                }
                wl_pointer_set_cursor(pointer, pointer_enter_serial,
                                      data->surface, data->hot_x, data->hot_y);
                wl_surface_commit(data->surface);
                return 0;
            }

            int main(void) {
                struct wl_pointer ptr = {0};
                struct wl_surface surf = {0};
                SDL_WaylandInput input = {SDL_FALSE, SDL_TRUE};
                int dummy_shm = 1;

                Wayland_CursorData default_arrow = {&surf, SDL_SYSTEM_CURSOR_ARROW, NULL, 0, 0};
                assert(ShowCursorWebosPath(&ptr, 42, &input, &default_arrow) == 0);
                assert(g_set_cursor_calls == 1);
                assert(g_commit_calls == 1);
                assert(g_last_hot_x == 255 && g_last_hot_y == 255);
                assert(g_system_cursor_lookups == 0);
                assert(input.cursor_visible == SDL_TRUE);
                assert(input.relative_mode_override == SDL_FALSE);
                assert(g_unlock_calls == 1);

                Wayland_CursorData hand_cursor = {&surf, SDL_SYSTEM_CURSOR_HAND, NULL, 4, 5};
                assert(ShowCursorWebosPath(&ptr, 43, &input, &hand_cursor) == 0);
                assert(g_system_cursor_lookups == 1);
                assert(g_last_hot_x == 4 && g_last_hot_y == 5);

                Wayland_CursorData custom_cursor = {&surf, SDL_SYSTEM_CURSOR_ARROW, &dummy_shm, 7, 9};
                assert(ShowCursorWebosPath(&ptr, 44, &input, &custom_cursor) == 0);
                assert(g_system_cursor_lookups == 1);
                assert(g_last_hot_x == 7 && g_last_hot_y == 9);
                return 0;
            }
        ''')
        with tempfile.TemporaryDirectory() as temporary:
            src = Path(temporary) / 'cursor_test.c'
            exe = Path(temporary) / 'cursor_test'
            src.write_text(c_harness, encoding='utf-8')
            compile_res = subprocess.run(
                ['gcc', '-std=c11', '-Wall', '-Wextra', '-Werror', str(src), '-o', str(exe)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(compile_res.returncode, 0, compile_res.stdout + compile_res.stderr)
            run_res = subprocess.run([str(exe)], capture_output=True, text=True)
            self.assertEqual(run_res.returncode, 0, run_res.stdout + run_res.stderr)


if __name__ == '__main__':
    unittest.main()
