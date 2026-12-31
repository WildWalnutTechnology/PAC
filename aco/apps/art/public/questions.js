import { $, $$, button, esc, icon, thumb, toast } from "./common.js";
import { parseReply } from "./creative.js";

import { roundFor, nextRound } from "./rounds.js";

export function questionsFor(state, messages) {
  const last = messages.at(-1);
  const round = roundFor(messages);
  const key = last?.id;
  const cards = round?.type === "choose" ? round.images : [];
  const el = $("#questions");
  const items = round
    ? [{ text: round.text, options: round.options, multi: round.multi, input: "其他，请直接输入…" }]
    : last?.job?.kind === "chat" && last.job.state === "completed"
      ? parseReply(last.text).questions
      : [];
  if (!items.length) {
    el.hidden = true;
    el.replaceChildren();
    delete el.dataset.id;
    return;
  }
  el.hidden = false;
  if (el.dataset.id === key) return;
  el.dataset.id = key;
  el.classList.toggle("direction-choice", !!cards.length);
  const ready = cards.length && cards.every((v) => v.image);
  const answers = items.map(() => ({ values: new Set(), free: "" }));
  let current = 0,
    lock = false;
  const letter = (i) => String.fromCharCode(65 + i);
  el.innerHTML =
    "<header>" +
    icon("MessagesSquare", 15) +
    ' 提问<span class="spacer"></span>' +
    button("previous-q", "ChevronLeft", "上一题") +
    '<span class="counter"></span>' +
    button("next-q", "ChevronRight", "下一题") +
    '</header><div class="question-list">' +
    items
      .map(
        (item, i) =>
          '<section data-q="' +
          i +
          '"><strong>' +
          esc(item.text) +
          (item.multi && !/多选|multiple/i.test(item.text) ? "（多选）" : "") +
          "</strong>" +
          item.options
            .map(
              (option, j) =>
                '<button data-answer="' +
                j +
                '" aria-pressed="false">' +
                (cards[j]
                  ? cards[j].image
                    ? thumb(cards[j].image, option)
                    : '<i class="direction-draft">' +
                      icon("Image", 22) +
                      "<small>方案 " +
                      (j + 1) +
                      "</small></i>"
                  : "") +
                "<span><kbd>" +
                letter(j) +
                "</kbd>" +
                esc(option) +
                (cards[j]?.recommended ? "（推荐）" : "") +
                (cards[j] ? "<small>" + esc(cards[j].reason) + "</small>" : "") +
                "</span></button>",
            )
            .join("") +
          (ready ? "<label hidden><kbd>" : "<label><kbd>") +
          letter(item.options.length) +
          '</kbd><input aria-label="' +
          esc(item.text) +
          '" maxlength="300" placeholder="' +
          esc(item.input) +
          '"></label></section>',
      )
      .join("") +
    "</div><footer>" +
    button("skip-q", "", "跳过", "secondary", true) +
    button("submit-q", "CornerDownLeft", "下一个", "primary", true) +
    "</footer>";
  const list = $(".question-list", el);
  const groups = $$("section", el);
  const prev = $("[data-act=previous-q]", el);
  const next = $("[data-act=next-q]", el);
  const submit = $("[data-act=submit-q]", el);
  function updateSubmit() {
    submit.disabled =
      lock || (current === items.length - 1 && !answers.some((a) => a.values.size || a.free.trim()));
  }
  function show(i) {
    current = Math.min(items.length - 1, Math.max(0, i));
    $(".counter", el).textContent = items.length === 1 ? "" : current + 1 + " / " + items.length;
    prev.hidden = next.hidden = items.length === 1;
    prev.disabled = current === 0;
    next.disabled = current === items.length - 1;
    $("span", submit).textContent = next.disabled ? "提交" : "下一个";
    submit.title = $("span", submit).textContent;
    submit.setAttribute("aria-label", submit.title);
    updateSubmit();
    list.scrollTop = groups[current].offsetTop;
  }
  function paint(i) {
    const a = answers[i];
    updateSubmit();
    $$("button", groups[i]).forEach((b, index) =>
      b.setAttribute("aria-pressed", String(a.values.has(index))),
    );
    $("label", groups[i]).classList.toggle("chosen", !!a.free.trim());
  }
  function respond(skip) {
    if (lock) return;
    const parts = items
      .map((q, i) => {
        const a = answers[i];
        const text = [...[...a.values].map((n) => q.options[n]), a.free.trim()].filter(Boolean).join("、");
        return text ? "Q: " + q.text + "\nA: " + text : "";
      })
      .filter(Boolean);
    if (!skip && !parts.length) return toast("请选择选项、填写答案或跳过。");
    const reply =
      (skip
        ? round?.type === "experiment"
          ? "跳过这轮选择，只保留复盘，不安排试验。"
          : "请跳过这些问题，根据已有信息继续，缺少的具体信息请留空。"
        : parts.join("\n")) + (!state.draft.prompt.trim() ? "" : "\n\n" + state.draft.prompt.trim());
    if (reply.length > 4000) return toast("回复超过 4000 字，请缩短后提交。");
    lock = true;
    submit.disabled = true;
    Promise.resolve()
      .then(() =>
        state.answer(
          round?.source ?? last,
          reply,
          round ? nextRound(round, answers[0].values, skip) : undefined,
        ),
      )
      .catch((error) => toast(error.message))
      .finally(() => {
        lock = false;
        updateSubmit();
      });
  }
  el.onclick = (e) => {
    e.stopPropagation();
    const b = e.target.closest("button");
    if (!b || lock) return;
    const action = b.dataset.act;
    if (action === "skip-q") return respond(true);
    if (action === "submit-q") return current === items.length - 1 ? respond(false) : show(current + 1);
    if (action === "previous-q" || action === "next-q") return show(current + (action === "next-q" ? 1 : -1));
    const i = Number(b.closest("section").dataset.q),
      j = Number(b.dataset.answer);
    const a = answers[i];
    if (!items[i].multi) {
      a.values.clear();
      a.free = $("input", groups[i]).value = "";
    }
    if (a.values.has(j)) a.values.delete(j);
    else a.values.add(j);
    paint(i);
    if (!items[i].multi) show(i + 1);
    else if (current !== i) show(i);
  };
  el.oninput = (e) => {
    const i = Number(e.target.closest("section").dataset.q);
    const a = answers[i];
    a.free = e.target.value;
    if (!items[i].multi) a.values.clear();
    paint(i);
    if (current !== i) show(i);
  };
  el.onkeydown = (e) => {
    if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.target.tagName === "INPUT") {
      if (e.key === "Enter") {
        e.preventDefault();
        submit.click();
      }
      return;
    }
    if (!/^[a-g]$/i.test(e.key)) return;
    e.preventDefault();
    const n = e.key.toUpperCase().charCodeAt(0) - 65;
    if (n === items[current].options.length) $("input", groups[current]).focus();
    else $('[data-answer="' + n + '"]', groups[current])?.click();
  };
  show(0);
}
