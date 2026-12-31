import { $, $$, button, dialog, esc } from "./common.js";
import { inThread } from "./workflow.js";
import { parseReply } from "./creative.js";
import { itemEditor } from "./library.js";

// Only visible text from checked turns in the current thread is copied.
// References, research metadata, agent settings and hidden job data stay out.
export function fromConversation(state, through) {
  const { doc, chatId } = state;
  if (!doc) return;
  const rows = [];
  for (const m of doc.messages) {
    if (!inThread(m, chatId)) continue;
    const user = m.role === "user";
    const text = (
      user ? m.text : m.job?.kind === "chat" && m.job?.state === "completed" ? parseReply(m.text).text : ""
    )?.trim();
    if (text) rows.push({ user, text });
    if (m.id === through) break;
  }
  if (!rows.length)
    return itemEditor(state, { type: "skill", kind: state.draft.kind, prompt: state.draft.prompt });
  const title = doc.title.slice(0, 70);
  const modal = dialog(
    "将对话保存为技能",
    '<section class="thread-skill"><p>选出要复用的步骤。下一步可以修改内容，图片和附件不会一起保存。</p><div>' +
      rows
        .map(
          (row, i) =>
            '<label><input type="checkbox" value="' +
            i +
            '" ' +
            (row.user ? "checked" : "") +
            "><span><b>" +
            (row.user ? "你的要求" : "Agent 回复") +
            "</b>" +
            esc(row.text) +
            "</span></label>",
        )
        .join("") +
      '</div><footer><button data-toggle type="button">取消全选</button><span class="spacer"></span><small aria-live="polite"></small></footer></section>',
    button("done", "", "取消", "secondary", true) +
      button("review-skill", "Pencil", "编辑技能", "primary", true),
  );
  const boxes = $$(".thread-skill input", modal),
    whole = $("[data-toggle]", modal),
    next = $('[data-act="review-skill"]', modal);
  let prompt;
  function update() {
    const chosen = boxes.filter((b) => b.checked);
    const body = chosen
      .map((b, i) => {
        const row = rows[Number(b.value)];
        return i + 1 + ". " + (row.user ? "" : "参考示例 · ") + row.text;
      })
      .join("\n");
    prompt = "按以下流程处理新任务，用本次提供的素材和要求替换示例中的具体内容。\n" + body;
    const size = chosen.length ? prompt.length : 0;
    const meter = $(".thread-skill small", modal);
    meter.textContent = "已选 " + chosen.length + " 项 · " + size + " / 3500 字";
    meter.classList.toggle("too-long", size > 3500);
    next.disabled = !chosen.length || size > 3500;
    whole.textContent = chosen.length ? "清空选择" : "全选";
  }
  for (const el of boxes) el.onchange = update;
  whole.onclick = () => {
    const on = !boxes.some((b) => b.checked);
    boxes.forEach((b) => (b.checked = on));
    update();
  };
  next.onclick = () => itemEditor(state, { type: "skill", kind: "chat", title, prompt });
  update();
}
