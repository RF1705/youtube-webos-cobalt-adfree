#ifndef STARBOARD_WEBOS_ARM_VOICE_IME_SESSION_H_
#define STARBOARD_WEBOS_ARM_VOICE_IME_SESSION_H_

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string>

namespace starboard {
namespace shared {
namespace webos {

// Pure state machine for the native webOS VKB / voice-dictation fallback
// session. Keeps UTF-8 text accumulation, codepoint-safe backspace, explicit
// return submission, LG STT auto-submit (with 150 ms chunk drain and
// SDL_TEXTEDITING preedit protection), cancel semantics, and panel visibility /
// hidden-idle tracking independent of SDL so it can be exercised directly by
// host tests.
class VoiceImeSession {
 public:
  static constexpr size_t kMaxBufferBytes = 512;
  static constexpr uint32_t kInitialShowGraceMs = 250;
  static constexpr uint32_t kHiddenIdleTimeoutMs = 2000;
  static constexpr uint32_t kSttAutoSubmitDrainMs = 150;

  enum class Action {
    kNone,
    kSubmit,
    kCancel,
  };

  enum class PanelTransition {
    kNone,
    kBecameVisible,
    kBecameHidden,
  };

  struct Result {
    Action action = Action::kNone;
    std::string query;
    const char* reason = "";
  };

  struct PollEvent {
    PanelTransition transition = PanelTransition::kNone;
    Result result;
  };

  void Start(uint32_t now_ms) {
    buffer_.clear();
    cancelled_ = false;
    saw_shown_ = false;
    saw_hidden_after_show_ = false;
    panel_visible_ = false;
    saw_text_editing_ = false;
    stt_handoff_pending_ = false;
    stt_auto_submit_armed_ = false;
    active_ = true;
    started_at_ms_ = now_ms;
    hidden_activity_ms_ = now_ms;
    stt_auto_submit_deadline_ms_ = 0;
  }

  void Reset() {
    buffer_.clear();
    cancelled_ = false;
    saw_shown_ = false;
    saw_hidden_after_show_ = false;
    panel_visible_ = false;
    saw_text_editing_ = false;
    stt_handoff_pending_ = false;
    stt_auto_submit_armed_ = false;
    active_ = false;
    started_at_ms_ = 0;
    hidden_activity_ms_ = 0;
    stt_auto_submit_deadline_ms_ = 0;
  }

  bool active() const { return active_; }
  bool cancelled() const { return cancelled_; }
  bool saw_shown() const { return saw_shown_; }
  bool panel_visible() const { return panel_visible_; }
  bool panel_hidden_after_show() const {
    return active_ && saw_shown_ && !panel_visible_;
  }
  bool saw_text_editing() const { return saw_text_editing_; }
  bool stt_handoff_pending() const { return stt_handoff_pending_; }
  bool stt_auto_submit_armed() const { return stt_auto_submit_armed_; }
  uint32_t stt_auto_submit_deadline_ms() const {
    return stt_auto_submit_deadline_ms_;
  }
  const std::string& buffer() const { return buffer_; }

  void NoteActivity(uint32_t now_ms) {
    if (!active_) return;
    hidden_activity_ms_ = now_ms;
  }

  void NoteTextEditing(uint32_t now_ms, size_t text_length) {
    if (!active_) return;
    hidden_activity_ms_ = now_ms;
    if (text_length > 0) {
      saw_text_editing_ = true;
    }
  }

  size_t AppendText(const char* text,
                    uint32_t now_ms,
                    size_t* out_codepoints = nullptr) {
    if (out_codepoints) *out_codepoints = 0;
    if (!active_ || !text || !*text) return 0;
    const size_t len = std::strlen(text);
    const size_t before = buffer_.size();
    size_t codepoints = 0;
    size_t i = 0;
    while (i < len) {
      const unsigned char c = static_cast<unsigned char>(text[i]);
      if (c == '\r' || c == '\n') {
        ++i;
        continue;
      }
      size_t seq_len = 1;
      if ((c & 0xE0) == 0xC0) {
        seq_len = 2;
      } else if ((c & 0xF0) == 0xE0) {
        seq_len = 3;
      } else if ((c & 0xF8) == 0xF0) {
        seq_len = 4;
      }
      if (i + seq_len > len) {
        seq_len = len - i;
      }
      if (buffer_.size() + seq_len > kMaxBufferBytes) {
        break;
      }
      buffer_.append(text + i, seq_len);
      if ((c & 0xC0) != 0x80) {
        ++codepoints;
      }
      i += seq_len;
    }
    const size_t added = buffer_.size() - before;
    if (out_codepoints) *out_codepoints = codepoints;
    if (added > 0) {
      hidden_activity_ms_ = now_ms;
    }
    if (codepoints > 0) {
      if (stt_auto_submit_armed_) {
        stt_auto_submit_deadline_ms_ = now_ms + kSttAutoSubmitDrainMs;
      } else if (codepoints >= 2 &&
                 (stt_handoff_pending_ || !saw_text_editing_)) {
        stt_auto_submit_armed_ = true;
        stt_auto_submit_deadline_ms_ = now_ms + kSttAutoSubmitDrainMs;
      } else if (codepoints == 1) {
        // Single-codepoint keystroke: manual VKB typing waits for Enter.
        stt_handoff_pending_ = false;
      }
    }
    return added;
  }

  bool Backspace() {
    if (!active_) return false;
    DisarmSttAutoSubmit();
    if (buffer_.empty()) return false;
    while (!buffer_.empty() &&
           (static_cast<unsigned char>(buffer_.back()) & 0xC0) == 0x80) {
      buffer_.pop_back();
    }
    if (!buffer_.empty()) {
      buffer_.pop_back();
    }
    return true;
  }

  void Clear() {
    if (!active_) return;
    DisarmSttAutoSubmit();
    saw_text_editing_ = false;
    buffer_.clear();
  }

  Result Cancel(const char* reason = "escape") {
    cancelled_ = true;
    active_ = false;
    saw_shown_ = false;
    saw_hidden_after_show_ = false;
    panel_visible_ = false;
    saw_text_editing_ = false;
    stt_handoff_pending_ = false;
    stt_auto_submit_armed_ = false;
    stt_auto_submit_deadline_ms_ = 0;
    buffer_.clear();
    return Result{Action::kCancel, "", reason ? reason : "escape"};
  }

  Result CommitOnReturn() {
    if (!active_) return Result{};
    const bool was_cancelled = cancelled_;
    std::string trimmed = TrimQuery(buffer_);
    active_ = false;
    saw_shown_ = false;
    saw_hidden_after_show_ = false;
    panel_visible_ = false;
    saw_text_editing_ = false;
    stt_handoff_pending_ = false;
    stt_auto_submit_armed_ = false;
    stt_auto_submit_deadline_ms_ = 0;
    buffer_.clear();
    if (!was_cancelled && !trimmed.empty()) {
      return Result{Action::kSubmit, trimmed, "return"};
    }
    return Result{Action::kCancel, "",
                  was_cancelled ? "return-cancelled" : "return-empty"};
  }

  // Tracks panel visibility transitions without killing the session on panel
  // hide (so LG's VKB can hand off to STT voice dictation). Auto-submits
  // ("stt-commit") once the 150 ms STT chunk drain expires, and cancels cleanly
  // without submitting if text input becomes inactive (osk_leave) or if the
  // panel stays hidden and idle past kHiddenIdleTimeoutMs.
  PollEvent Poll(uint32_t now_ms, bool panel_shown, bool text_input_active) {
    PollEvent event;
    if (!active_) return event;

    if (panel_shown && !panel_visible_) {
      const bool returning_from_hide = saw_shown_ && saw_hidden_after_show_;
      panel_visible_ = true;
      saw_shown_ = true;
      if (returning_from_hide) {
        stt_handoff_pending_ = true;
        saw_text_editing_ = false;
      }
      event.transition = PanelTransition::kBecameVisible;
    } else if (!panel_shown && panel_visible_) {
      panel_visible_ = false;
      saw_hidden_after_show_ = true;
      hidden_activity_ms_ = now_ms;
      event.transition = PanelTransition::kBecameHidden;
    }

    if (stt_auto_submit_armed_ &&
        (static_cast<int32_t>(now_ms - stt_auto_submit_deadline_ms_) >= 0 ||
         !text_input_active)) {
      event.result = FinishSttCommit();
      return event;
    }

    const uint32_t elapsed_ms = static_cast<uint32_t>(now_ms - started_at_ms_);
    if (!text_input_active &&
        (saw_shown_ || elapsed_ms >= kInitialShowGraceMs)) {
      event.result = Cancel("text-inactive");
      return event;
    }

    if (!panel_visible_ && !stt_auto_submit_armed_) {
      const uint32_t idle_ms =
          static_cast<uint32_t>(now_ms - hidden_activity_ms_);
      if (idle_ms >= kHiddenIdleTimeoutMs) {
        event.result = Cancel("hidden-timeout");
        return event;
      }
    }

    return event;
  }

  static std::string TrimQuery(const std::string& input) {
    size_t begin = 0;
    while (begin < input.size() &&
           (input[begin] == ' ' || input[begin] == '\t' ||
            input[begin] == '\r' || input[begin] == '\n')) {
      ++begin;
    }
    size_t end = input.size();
    while (end > begin &&
           (input[end - 1] == ' ' || input[end - 1] == '\t' ||
            input[end - 1] == '\r' || input[end - 1] == '\n')) {
      --end;
    }
    return input.substr(begin, end - begin);
  }

 private:
  void DisarmSttAutoSubmit() {
    stt_handoff_pending_ = false;
    stt_auto_submit_armed_ = false;
    stt_auto_submit_deadline_ms_ = 0;
  }

  Result FinishSttCommit() {
    std::string trimmed = TrimQuery(buffer_);
    active_ = false;
    saw_shown_ = false;
    saw_hidden_after_show_ = false;
    panel_visible_ = false;
    saw_text_editing_ = false;
    stt_handoff_pending_ = false;
    stt_auto_submit_armed_ = false;
    stt_auto_submit_deadline_ms_ = 0;
    buffer_.clear();
    if (!trimmed.empty()) {
      return Result{Action::kSubmit, trimmed, "stt-commit"};
    }
    return Result{Action::kCancel, "", "stt-empty"};
  }

  bool active_ = false;
  bool cancelled_ = false;
  bool saw_shown_ = false;
  bool saw_hidden_after_show_ = false;
  bool panel_visible_ = false;
  bool saw_text_editing_ = false;
  bool stt_handoff_pending_ = false;
  bool stt_auto_submit_armed_ = false;
  uint32_t started_at_ms_ = 0;
  uint32_t hidden_activity_ms_ = 0;
  uint32_t stt_auto_submit_deadline_ms_ = 0;
  std::string buffer_;
};

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_WEBOS_ARM_VOICE_IME_SESSION_H_
