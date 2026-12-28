#include <cassert>
#include <cstdio>
#include <cstring>
#include <string>

#include "starboard/webos/arm/voice_ime_session.h"

int main() {
  using ::starboard::shared::webos::VoiceImeSession;
  using Action = VoiceImeSession::Action;
  using Transition = VoiceImeSession::PanelTransition;

  // 1. Multi-chunk UTF-8 accumulation (>31 bytes, mirroring SDL_TEXTINPUT
  // 31-byte chunking), newline stripping, and explicit Return submit.
  {
    VoiceImeSession session;
    assert(!session.active());
    session.Start(1000);
    assert(session.active());
    assert(!session.cancelled());
    assert(!session.saw_shown());
    assert(!session.panel_visible());
    assert(!session.panel_hidden_after_show());
    assert(!session.saw_text_editing());
    assert(!session.stt_handoff_pending());
    assert(!session.stt_auto_submit_armed());

    const char* chunk1 = "  café música brasileira ";     // 27 bytes
    const char* chunk2 = "ao vivo\r\n 東京 2026  ";       // 22 bytes
    size_t cp1 = 0, cp2 = 0;
    const size_t added1 = session.AppendText(chunk1, 1010, &cp1);
    const size_t added2 = session.AppendText(chunk2, 1020, &cp2);
    assert(added1 == std::strlen(chunk1));
    assert(added2 == std::strlen(chunk2) - 2);  // \r and \n skipped
    assert(cp1 == 25);
    assert(cp2 == 17);
    assert(session.buffer().size() > 31);
    assert(session.buffer() == "  café música brasileira ao vivo 東京 2026  ");

    const auto result = session.CommitOnReturn();
    assert(result.action == Action::kSubmit);
    assert(result.query == "café música brasileira ao vivo 東京 2026");
    assert(std::strcmp(result.reason, "return") == 0);
    assert(!session.active());
    assert(session.buffer().empty());
  }

  // 2. UTF-8 multi-byte backspace deletion (1-, 2-, 3-, and 4-byte codepoints)
  // plus Clear().
  {
    VoiceImeSession session;
    session.Start(2000);
    // "a" (1B) + "é" (2B) + "東" (3B) + "🎵" (4B) = 10 bytes.
    session.AppendText("a\xC3\xA9\xE6\x9D\xB1\xF0\x9F\x8E\xB5", 2010);
    assert(session.buffer().size() == 10);

    assert(session.Backspace());  // removes 4-byte emoji
    assert(session.buffer() == "a\xC3\xA9\xE6\x9D\xB1");
    assert(session.buffer().size() == 6);

    assert(session.Backspace());  // removes 3-byte CJK
    assert(session.buffer() == "a\xC3\xA9");
    assert(session.buffer().size() == 3);

    assert(session.Backspace());  // removes 2-byte accented char
    assert(session.buffer() == "a");

    assert(session.Backspace());  // removes ASCII
    assert(session.buffer().empty());
    assert(!session.Backspace());  // empty buffer is a safe no-op

    session.NoteTextEditing(2015, 3);
    assert(session.saw_text_editing());
    session.AppendText("clear me", 2020);
    assert(!session.buffer().empty());
    session.Clear();
    assert(session.buffer().empty());
    assert(!session.saw_text_editing());

    const auto empty_return = session.CommitOnReturn();
    assert(empty_return.action == Action::kCancel);
    assert(std::strcmp(empty_return.reason, "return-empty") == 0);
    assert(!session.active());
  }

  // 3. Escape / Back cancel must NEVER submit even with non-empty buffer.
  {
    VoiceImeSession session;
    session.Start(3000);
    session.AppendText("do not search this", 3010);
    const auto cancelled = session.Cancel("back-key");
    assert(cancelled.action == Action::kCancel);
    assert(cancelled.query.empty());
    assert(std::strcmp(cancelled.reason, "back-key") == 0);
    assert(!session.active());
    assert(session.cancelled());
    assert(session.buffer().empty());

    assert(session.Poll(3500, false, false).result.action == Action::kNone);
    assert(session.CommitOnReturn().action == Action::kNone);
  }

  // 4. webOS 26 direct STT flow (no panel hidden -> visible bounce):
  // panel visible -> multi-codepoint AppendText (6-byte & 9-byte ASCII/CJK)
  // with no SDL_TEXTEDITING -> arms 150ms drain -> Poll() submits stt-commit.
  {
    // 4a. 9-byte ASCII spoken phrase without panel hidden bounce.
    VoiceImeSession session;
    session.Start(3600);
    assert(session.Poll(3650, true, true).transition ==
           Transition::kBecameVisible);
    assert(!session.stt_handoff_pending());
    assert(!session.saw_text_editing());

    size_t cp = 0;
    assert(session.AppendText("minecraft", 3800, &cp) == 9);
    assert(cp == 9);
    assert(session.stt_auto_submit_armed());
    assert(session.stt_auto_submit_deadline_ms() == 3950);
    assert(session.Poll(3949, true, true).result.action == Action::kNone);
    const auto submit = session.Poll(3950, true, true);
    assert(submit.result.action == Action::kSubmit);
    assert(submit.result.query == "minecraft");
    assert(std::strcmp(submit.result.reason, "stt-commit") == 0);
    assert(!session.active());

    // 4b. 6-byte (2 CJK codepoints) spoken phrase without panel hidden bounce.
    session.Start(3700);
    assert(session.Poll(3750, true, true).transition ==
           Transition::kBecameVisible);
    assert(session.AppendText("\xE6\x9D\xB1\xE4\xBA\xAC", 3800, &cp) == 6);
    assert(cp == 2);
    assert(session.stt_auto_submit_armed());
    const auto cjk2_submit = session.Poll(3950, true, true);
    assert(cjk2_submit.result.action == Action::kSubmit);
    assert(cjk2_submit.result.query == "\xE6\x9D\xB1\xE4\xBA\xAC");
    assert(std::strcmp(cjk2_submit.result.reason, "stt-commit") == 0);

    // 4c. 9-byte (3 CJK codepoints) spoken phrase without panel hidden bounce.
    session.Start(3800);
    assert(session.Poll(3850, true, true).transition ==
           Transition::kBecameVisible);
    assert(session.AppendText("\xE6\x9D\xB1\xE4\xBA\xAC\xE9\x83\xBD", 3900,
                              &cp) == 9);
    assert(cp == 3);
    assert(session.stt_auto_submit_armed());
    const auto cjk3_submit = session.Poll(4050, true, true);
    assert(cjk3_submit.result.action == Action::kSubmit);
    assert(cjk3_submit.result.query == "\xE6\x9D\xB1\xE4\xBA\xAC\xE9\x83\xBD");
    assert(std::strcmp(cjk3_submit.result.reason, "stt-commit") == 0);
  }

  // 5. Manual CJK composition protection: NoteTextEditing(now, >0) prevents
  // multi-codepoint AppendText from auto-submitting (even if preedit is later
  // cleared with NoteTextEditing(now, 0) right before commit).
  {
    VoiceImeSession session;
    session.Start(3900);
    assert(session.Poll(3920, true, true).transition ==
           Transition::kBecameVisible);
    session.NoteTextEditing(3930, 3);
    assert(session.saw_text_editing());
    // Clearing preedit right before commit must keep saw_text_editing_ set.
    session.NoteTextEditing(3940, 0);
    assert(session.saw_text_editing());

    size_t cp = 0;
    assert(session.AppendText("\xE6\x9D\xB1\xE4\xBA\xAC\xE9\x83\xBD", 3950,
                              &cp) == 9);
    assert(cp == 3);
    assert(!session.stt_auto_submit_armed());
    assert(session.Poll(4500, true, true).result.action == Action::kNone);
    assert(session.active());

    const auto manual = session.CommitOnReturn();
    assert(manual.action == Action::kSubmit);
    assert(manual.query == "\xE6\x9D\xB1\xE4\xBA\xAC\xE9\x83\xBD");
    assert(std::strcmp(manual.reason, "return") == 0);
  }

  // 6. Manual Latin typing protection: 1-codepoint ASCII and 1-codepoint
  // multi-byte accented characters never arm auto-submit and wait for Enter.
  {
    VoiceImeSession session;
    session.Start(3960);
    assert(session.Poll(3970, true, true).transition ==
           Transition::kBecameVisible);
    size_t cp = 0;
    assert(session.AppendText("c", 3980, &cp) == 1 && cp == 1);
    assert(session.AppendText("a", 3990, &cp) == 1 && cp == 1);
    assert(session.AppendText("f", 4000, &cp) == 1 && cp == 1);
    assert(session.AppendText("\xC3\xA9", 4010, &cp) == 2 && cp == 1);
    assert(!session.stt_auto_submit_armed());
    assert(session.Poll(4500, true, true).result.action == Action::kNone);
    assert(session.active());

    const auto manual = session.CommitOnReturn();
    assert(manual.action == Action::kSubmit);
    assert(manual.query == "caf\xC3\xA9");
    assert(std::strcmp(manual.reason, "return") == 0);
  }

  // 7. webOS 6.5.0 VKB -> STT handoff: panel visible -> hidden (300ms) ->
  // visible (stt_handoff_pending_, also clears saw_text_editing_) ->
  // multi-codepoint AppendText (>31-byte split chunks) -> 150ms drain ->
  // Poll() returns Action::kSubmit ("stt-commit").
  {
    VoiceImeSession session;
    session.Start(4000);
    auto ev1 = session.Poll(4100, true, true);
    assert(ev1.transition == Transition::kBecameVisible);
    assert(ev1.result.action == Action::kNone);
    assert(!session.stt_handoff_pending());

    // Even if user had earlier CJK preedit on VKB, swapping to STT resets it.
    session.NoteTextEditing(4200, 3);
    assert(session.saw_text_editing());

    auto ev2 = session.Poll(4500, false, true);
    assert(ev2.transition == Transition::kBecameHidden);
    assert(ev2.result.action == Action::kNone);
    assert(session.active());
    assert(session.panel_hidden_after_show());
    assert(!session.stt_handoff_pending());

    auto ev3 = session.Poll(4800, true, true);
    assert(ev3.transition == Transition::kBecameVisible);
    assert(ev3.result.action == Action::kNone);
    assert(session.stt_handoff_pending());
    assert(!session.saw_text_editing());
    assert(!session.stt_auto_submit_armed());

    const char* part1 = "  música clássica para estudar ";  // 33 bytes
    const char* part2 = "sem anúncios em 4K";               // 19 bytes
    const char* part3 = "!";                                 // 1-char tail
    assert(session.AppendText(part1, 6000) == std::strlen(part1));
    assert(session.stt_auto_submit_armed());
    assert(session.stt_auto_submit_deadline_ms() == 6150);

    assert(session.Poll(6080, true, true).result.action == Action::kNone);
    assert(session.AppendText(part2, 6080) == std::strlen(part2));
    assert(session.stt_auto_submit_deadline_ms() == 6230);

    assert(session.Poll(6160, true, true).result.action == Action::kNone);
    assert(session.AppendText(part3, 6160) == 1);
    assert(session.stt_auto_submit_deadline_ms() == 6310);

    assert(session.Poll(6309, true, true).result.action == Action::kNone);
    assert(session.active());

    const auto submit_ev = session.Poll(6310, true, true);
    assert(submit_ev.result.action == Action::kSubmit);
    assert(submit_ev.result.query ==
           "música clássica para estudar sem anúncios em 4K!");
    assert(std::strcmp(submit_ev.result.reason, "stt-commit") == 0);
    assert(!session.active());
    assert(session.buffer().empty());
  }

  // 8. webOS 6.5.0 VKB -> STT swap -> user backs out to VKB and types
  // 1-codepoint letters (including 3-byte UTF-8 single codepoint) -> clears
  // stt_handoff_pending_ and waits for explicit CommitOnReturn.
  {
    VoiceImeSession session;
    session.Start(7000);
    assert(session.Poll(7050, true, true).transition ==
           Transition::kBecameVisible);
    assert(session.Poll(7200, false, true).transition ==
           Transition::kBecameHidden);
    assert(session.Poll(7500, true, true).transition ==
           Transition::kBecameVisible);
    assert(session.stt_handoff_pending());

    assert(session.AppendText("\xE6\x9D\xB1", 7600) == 3);
    assert(!session.stt_handoff_pending());
    assert(!session.stt_auto_submit_armed());

    assert(session.AppendText("a", 7700) == 1);
    assert(session.AppendText("b", 7800) == 1);
    assert(session.Poll(8500, true, true).result.action == Action::kNone);
    assert(session.active());

    const auto manual = session.CommitOnReturn();
    assert(manual.action == Action::kSubmit);
    assert(manual.query == "\xE6\x9D\xB1" "ab");
    assert(std::strcmp(manual.reason, "return") == 0);
  }

  // 9. VKB -> user types letters -> Back hides panel -> 2000ms hidden-timeout
  // cancels cleanly without submitting and leaves the next session clean
  // (including across uint32_t tick wrap-around).
  {
    VoiceImeSession session;
    const uint32_t start_tick = 0xFFFFFA00u;
    session.Start(start_tick);
    assert(session.Poll(start_tick + 100u, true, true).transition ==
           Transition::kBecameVisible);
    session.AppendText("a", start_tick + 140u);
    session.AppendText("b", start_tick + 150u);
    const uint32_t hide_tick = start_tick + 200u;
    assert(session.Poll(hide_tick, false, true).transition ==
           Transition::kBecameHidden);
    assert(VoiceImeSession::kHiddenIdleTimeoutMs == 2000u);
    assert(session.Poll(hide_tick + VoiceImeSession::kHiddenIdleTimeoutMs - 1u,
                        false, true)
               .result.action == Action::kNone);
    assert(session.active());

    const auto timeout_ev = session.Poll(
        hide_tick + VoiceImeSession::kHiddenIdleTimeoutMs, false, true);
    assert(timeout_ev.result.action == Action::kCancel);
    assert(timeout_ev.result.query.empty());
    assert(std::strcmp(timeout_ev.result.reason, "hidden-timeout") == 0);
    assert(!session.active());
    assert(session.buffer().empty());

    session.Start(hide_tick + 2500u);
    assert(session.buffer().empty());
    assert(!session.stt_handoff_pending());
    assert(!session.stt_auto_submit_armed());
  }

  // 10. Backspace and Clear disarm a pending stt_auto_submit_deadline_ms_.
  {
    VoiceImeSession session;
    session.Start(9000);
    assert(session.Poll(9050, true, true).transition ==
           Transition::kBecameVisible);
    session.AppendText("cats", 9500);
    assert(session.stt_auto_submit_armed());
    assert(session.Backspace());
    assert(!session.stt_auto_submit_armed());
    assert(session.stt_auto_submit_deadline_ms() == 0);
    assert(session.buffer() == "cat");
    assert(session.Poll(9800, true, true).result.action == Action::kNone);
    assert(session.active());

    session.Start(10000);
    assert(session.Poll(10050, true, true).transition ==
           Transition::kBecameVisible);
    session.AppendText("dogs", 10500);
    assert(session.stt_auto_submit_armed());
    session.Clear();
    assert(!session.stt_auto_submit_armed());
    assert(session.stt_auto_submit_deadline_ms() == 0);
    assert(session.buffer().empty());
    assert(session.Poll(10800, true, true).result.action == Action::kNone);
    assert(session.active());
  }

  // 11. text_active == false (osk_leave) cancels cleanly without submitting
  // when STT auto-submit is not armed (and respects startup grace), whereas
  // an already-armed STT phrase commits cleanly on osk_leave.
  {
    VoiceImeSession session;
    session.Start(11000);
    assert(session.Poll(11100, false, false).result.action == Action::kNone);
    assert(session.active());

    const auto early_leave = session.Poll(
        11000 + VoiceImeSession::kInitialShowGraceMs, false, false);
    assert(early_leave.result.action == Action::kCancel);
    assert(std::strcmp(early_leave.result.reason, "text-inactive") == 0);

    session.Start(12000);
    assert(session.Poll(12050, true, true).transition ==
           Transition::kBecameVisible);
    session.AppendText("a", 12060);
    session.AppendText("b", 12065);
    const auto leave_ev = session.Poll(12070, false, false);
    assert(leave_ev.result.action == Action::kCancel);
    assert(std::strcmp(leave_ev.result.reason, "text-inactive") == 0);

    session.Start(13000);
    assert(session.Poll(13050, true, true).transition ==
           Transition::kBecameVisible);
    session.AppendText("spoken phrase", 13500);
    assert(session.stt_auto_submit_armed());
    const auto stt_leave = session.Poll(13520, false, false);
    assert(stt_leave.result.action == Action::kSubmit);
    assert(stt_leave.result.query == "spoken phrase");
    assert(std::strcmp(stt_leave.result.reason, "stt-commit") == 0);
  }

  // 12. Buffer cap preserves valid UTF-8 codepoint boundaries.
  {
    VoiceImeSession session;
    session.Start(14000);
    std::string fill(VoiceImeSession::kMaxBufferBytes - 1, 'a');
    assert(session.AppendText(fill.c_str(), 14010) ==
           VoiceImeSession::kMaxBufferBytes - 1);
    assert(session.AppendText("\xE6\x9D\xB1", 14020) == 0);
    assert(session.buffer().size() == VoiceImeSession::kMaxBufferBytes - 1);
  }

  std::puts("VoiceImeSession state machine tests passed");
  return 0;
}
