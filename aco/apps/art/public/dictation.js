import { $, ask, button, icon, toast } from "./common.js";

export function voiceButton() {
  return button("voice", "AudioLines", "语音输入", "send voice", false, 'aria-pressed="false"');
}

// Dictation only fills the current draft. It never submits a message or switches projects.
export async function dictate(state, trigger) {
  if (state.stopVoice) return state.stopVoice(true);
  const input = $("#chat #prompt");
  const draft = state.draft;
  if (!input || input.value.trim() || state.sending || draft.kind !== "chat") return;
  const Recognizer = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
  if (!Recognizer) {
    input.focus();
    return toast("当前浏览器不支持语音输入，可直接使用系统听写。");
  }
  if (
    !(await ask(
      "语音输入",
      "浏览器将请求麦克风权限，语音可能交由浏览器的识别服务处理。识别结果只会填入草稿，按 Esc 可取消。",
      undefined,
      "开始听写",
    ))
  )
    return;
  if (!input.isConnected || draft !== state.draft || input.value.trim() || state.sending || state.stopVoice)
    return;
  const recognition = new Recognizer();
  recognition.lang = document.documentElement.lang || "zh-CN";
  recognition.continuous = false;
  recognition.interimResults = true;
  const initial = input.value;
  let transcript = "";
  let finished = false;
  let stopping = false;
  let timeout;
  function cleanup(accept) {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    state.stopVoice = null;
    if (!input.isConnected || draft !== state.draft) return;
    input.readOnly = false;
    input.value = accept && transcript ? transcript : initial;
    trigger.setAttribute("aria-label", "语音输入");
    trigger.title = "语音输入";
    trigger.setAttribute("aria-pressed", "false");
    trigger.innerHTML = icon("AudioLines", 18);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (accept && !document.hidden) input.focus({ preventScroll: true });
  }
  function stop(keep = false) {
    if (finished) return;
    if (!keep) {
      cleanup(false);
      recognition.abort();
    } else if (!stopping) {
      stopping = true;
      timeout = setTimeout(() => {
        cleanup(true);
        recognition.abort();
      }, 2500);
      recognition.stop();
    }
  }
  recognition.onresult = (e) => {
    if (finished || !input.isConnected || draft !== state.draft) return;
    transcript = Array.from(e.results, (row) => row[0].transcript)
      .join("")
      .trim()
      .slice(0, input.maxLength);
    input.value = transcript;
    input.scrollTop = input.scrollHeight;
  };
  recognition.onerror = (e) => {
    if (finished) return;
    cleanup(false);
    if (e.error !== "aborted")
      toast(
        {
          "not-allowed": "没有麦克风权限，请在浏览器设置中允许后重试。",
          "service-not-allowed": "当前浏览器未开启语音识别，请使用系统听写。",
          "audio-capture": "找不到可用的麦克风。",
          "no-speech": "没有听到声音，请再试一次。",
          network: "语音识别服务连接失败，可以使用系统听写。",
        }[e.error] || "暂时无法识别语音。",
      );
  };
  recognition.onend = () => cleanup(true);
  state.stopVoice = stop;
  trigger.setAttribute("aria-pressed", "true");
  trigger.setAttribute("aria-label", "结束听写");
  trigger.title = "结束听写";
  trigger.innerHTML = icon("Square", 15);
  input.readOnly = true;
  input.value = "正在听写…";
  try {
    recognition.start();
  } catch (error) {
    cleanup(false);
    throw error;
  }
}
