import { $, $$, icon } from "./common.js";

// Use just the frame ratio. A platform preset must not resample the source.
const platforms = [
  [
    "Instagram",
    [
      ["竖版帖子", "4:5"],
      ["方形帖子", "1:1"],
      ["人像照片", "3:4"],
      ["快拍 / Reels", "9:16"],
      ["横版帖子", "1.91:1"],
    ],
  ],
  [
    "Facebook",
    [
      ["动态照片", "1:1"],
      ["人像帖子", "4:5"],
      ["链接预览", "1.91:1"],
      ["快拍", "9:16"],
    ],
  ],
  [
    "TikTok",
    [
      ["竖版视频", "9:16"],
      ["方形视频", "1:1"],
      ["横版视频", "16:9"],
    ],
  ],
  [
    "YouTube",
    [
      ["视频封面", "16:9"],
      ["Shorts", "9:16"],
      ["社区帖子", "1:1"],
    ],
  ],
  [
    "LinkedIn",
    [
      ["文章封面", "1.91:1"],
      ["动态", "1:1"],
      ["个人主页横幅", "4:1"],
    ],
  ],
  [
    "X",
    [
      ["横版推文", "16:9"],
      ["方形推文", "1:1"],
      ["个人主页横幅", "3:1"],
    ],
  ],
  [
    "Pinterest",
    [
      ["标准图钉", "2:3"],
      ["全屏图钉", "9:16"],
    ],
  ],
  [
    "小红书",
    [
      ["竖版笔记", "3:4"],
      ["方形笔记", "1:1"],
      ["横版笔记", "4:3"],
    ],
  ],
  [
    "抖音",
    [
      ["竖版封面", "9:16"],
      ["图文封面", "3:4"],
      ["横版视频", "16:9"],
    ],
  ],
  [
    "微信公众号",
    [
      ["头条封面", "2.35:1"],
      ["次条封面", "1:1"],
    ],
  ],
];

const general = ["1:1", "3:4", "2:3", "9:16", "4:3", "3:2", "16:9"];
const groups = [["通用", general.map((value) => [value, value])], ...platforms];

export function cropList(controls, select, setRatio) {
  const panel = $(".crop-channels", controls);
  const marker = (ratio) => {
    const [w, h] = ratio.split(":").map(Number);
    const scale = 14 / Math.max(w, h);
    return (
      '<i><b style="width:' + Math.round(w * scale) + "px;height:" + Math.round(h * scale) + 'px"></b></i>'
    );
  };
  panel.innerHTML = groups
    .map(
      ([name, formats], i) =>
        '<div class="crop-group"><button data-channel="' +
        i +
        '" aria-controls="crop-choices-' +
        i +
        '" aria-expanded="' +
        (i === 0) +
        '">' +
        icon("ChevronRight", 13) +
        name +
        "</button>" +
        '<div role="listbox" aria-label="' +
        name +
        '" id="crop-choices-' +
        i +
        '" ' +
        (i === 0 ? "" : "hidden") +
        ">" +
        formats
          .map(
            ([label, ratio]) =>
              '<button role="option" aria-selected="false" data-ratio="' +
              ratio +
              '">' +
              icon("Check", 13) +
              marker(ratio) +
              "<span>" +
              label +
              "</span>" +
              (i === 0 ? "" : "<small>" + ratio + "</small>") +
              "</button>",
          )
          .join("") +
        "</div></div>",
    )
    .join("");
  const channels = $$("[data-channel]", panel);
  const rows = $$("[role=option]", panel);
  const options = (el) => el.nextElementSibling;
  function expand(btn, open) {
    btn.setAttribute("aria-expanded", String(open));
    options(btn).hidden = !open;
    if (open) {
      const top = panel.getBoundingClientRect().top;
      const bottom = options(btn).getBoundingClientRect().bottom;
      if (bottom > top + panel.clientHeight)
        panel.scrollTop += Math.min(bottom - top - panel.clientHeight, btn.getBoundingClientRect().top - top);
    }
  }
  function mark(current) {
    for (const row of rows) row.setAttribute("aria-selected", String(current === row));
  }
  panel.onclick = (e) => {
    const btn = e.target.closest("button");
    if (btn?.hasAttribute("data-channel")) return expand(btn, options(btn).hidden);
    if (!btn?.dataset.ratio) return;
    setRatio(btn.dataset.ratio);
    mark(btn);
  };
  panel.onkeydown = (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const group = btn.closest(".crop-group");
    const header = $("[data-channel]", group);
    const visible = $$("button", panel).filter((el) => !el.closest("[hidden]"));
    const i = visible.indexOf(btn);
    const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: visible.length - 1 }[e.key];
    if (typeof to === "number") visible[to]?.focus();
    else if (e.key === "ArrowRight") {
      expand(header, true);
      $("[role=option]", group).focus();
    } else if (e.key === "ArrowLeft") {
      if (btn === header) expand(header, false);
      header.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return () => {
    const value = select.selectedOptions[0].label;
    const match = rows.find((r) => r.dataset.ratio === value);
    mark(match);
    if (match && options(channels[0]).contains(match)) expand(channels[0], true);
  };
}
