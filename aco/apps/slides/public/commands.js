import { searchText, ui, uiLocale } from "./i18n.js";
import { fromBase64 } from "./binary.js";
import { narrationDialog } from "./narration.js";
// These controls call the same document commands as the canvas ribbon.
const actions = [
  [
    ui("功能区"),
    [
      [ui("开始"), "Home"],
      [ui("插入"), "Insert"],
      [ui("绘图"), "Draw"],
      [ui("设计"), "Design"],
      [ui("切换"), "Transitions"],
      [ui("动画"), "Animations"],
      [ui("幻灯片放映"), "Slide Show"],
      [ui("录制"), "Record"],
      [ui("审阅"), "Review"],
      [ui("视图"), "View"],
    ].map(([title, tab]) => [title, "view.tab", { tab }]),
  ],
  [
    ui("幻灯片"),
    [
      [ui("新建幻灯片"), "slide.new", "layout"],
      [ui("复制当前幻灯片"), "slide.duplicate"],
      [ui("更改版式"), "slide.layout", "layout"],
      [ui("重置版式"), "slide.reset"],
      [ui("编辑演讲备注"), "slide.notes", "notes"],
      [ui("从其他文稿重用幻灯片"), "app.reuseSlidesDialog"],
    ],
  ],
  [
    ui("插入"),
    [
      [ui("文本框"), "insert.textBox", "text"],
      [ui("图片"), "app.insertPictureDialog"],
      [ui("表格"), "insert.table", "table"],
      [ui("图表"), "insert.chart", "chart"],
      [ui("音频"), "app.insertAudioDialog"],
      [ui("录制本页旁白"), "insert.audio", "narration"],
      [ui("视频"), "app.insertVideoDialog"],
      [ui("为对象设置动作"), "shape.action", "action"],
      [ui("页眉和页脚"), "design.headerFooter", "footer"],
    ],
  ],
  [
    ui("效果与放映"),
    [
      [ui("幻灯片切换"), "transition.set", "transition"],
      [ui("添加动画"), "animation.add", "animation"],
      [ui("动画窗格"), "view.pane", { pane: "animation" }],
      [ui("从头放映"), "show.fromStart"],
      [ui("从当前页放映"), "show.fromCurrent"],
      [ui("演讲者视图"), "show.presenter", { on: true }],
      [ui("设置幻灯片放映"), "show.setup", "setup"],
      [ui("定义自定义放映"), "show.customShow", "custom"],
    ],
  ],
  [
    ui("视图与审阅"),
    [
      [ui("普通视图"), "view.normal"],
      [ui("大纲视图"), "view.outline"],
      [ui("幻灯片浏览"), "view.sorter"],
      [ui("备注页"), "view.notesPage"],
      [ui("幻灯片母版"), "view.slideMaster"],
      [ui("备注母版"), "view.notesMaster"],
      [ui("讲义母版"), "view.handoutMaster"],
      [ui("关闭母版视图"), "view.closeMaster"],
      [ui("选择窗格"), "view.pane", { pane: "selection" }],
      [ui("添加批注"), "comment.add", "comment"],
      [ui("批注窗格"), "view.pane", { pane: "comments" }],
      [ui("查找"), "app.find"],
      [ui("替换"), "app.replace"],
      [ui("导出文件"), "app.exportDialog"],
      [ui("导出 PDF"), "app.print", "pdf"],
      [ui("另存为 PowerPoint 或 ODP"), "file.saveBytes", "office"],
      [ui("打印预览"), "app.backstage", { page: "print" }],
      [ui("搜索全部编辑命令"), "app.palette"],
    ],
  ],
];

function element(tag, text) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  return item;
}

async function showDetails(client) {
  const { unzipSync, strFromU8 } = await import("./engine/pac-zip.js");
  const { data } = await client.execute("file.saveBytes", { format: "deckcraft" });
  const bytes = fromBase64(data);
  const manifest = unzipSync(bytes, { filter: (entry) => entry.name === "presentation.json" })[
    "presentation.json"
  ];
  const { presentation: model } = JSON.parse(strFromU8(manifest));
  return { settings: model.show, shows: model.customShows || [] };
}

export function commandDialog(client, modal, close, focus, onError, exportOffice) {
  async function run(id, params) {
    await client.execute(id, params || {});
    focus();
  }

  async function configure(title, id, kind) {
    if (kind === "narration") return narrationDialog(client, modal, close, focus);
    const doc = await client.execute("document.inspect");
    const root = element("div");
    root.className = "command-fields";
    function field(label, control) {
      const wrapper = element("label");
      wrapper.append(element("span", label), control);
      root.append(wrapper);
      return control;
    }
    function choice(label, options, selected) {
      const select = element("select");
      for (const [value, label] of options) {
        const option = element("option", label);
        option.value = String(value);
        select.append(option);
      }
      if (selected !== undefined) select.value = String(selected);
      return field(label, select);
    }
    function input(label, value = "", long = false) {
      const item = element(long ? "textarea" : "input");
      item.value = value;
      if (long) item.rows = 3;
      return field(label, item);
    }
    function number(label, value, min, max, step = 1) {
      const item = element("input");
      Object.assign(item, { type: "number", value, min, max, step });
      item.required = true;
      return field(label, item);
    }
    function tick(label, checked) {
      const item = element("input");
      item.type = "checkbox";
      item.checked = Boolean(checked);
      const wrapper = element("label");
      wrapper.className = "check-field";
      wrapper.append(item, element("span", label));
      root.append(wrapper);
      return item;
    }
    const slideOptions = doc.slides.map((s) => [
      s.index,
      s.index + 1 + "　" + (s.title || ui("无标题")),
    ]);
    let params;
    switch (kind) {
      case "layout": {
        const current = doc.slides[doc.selection.slide]?.layout;
        const layout = choice(
          ui("幻灯片版式"),
          doc.layouts.map((l) => [l.name, l.name]),
          current,
        );
        params = () => ({ layout: layout.value });
        break;
      }
      case "table": {
        const rows = number(ui("行数"), 3, 1, 75),
          cols = number(ui("列数"), 4, 1, 75);
        params = () => ({ rows: rows.valueAsNumber, cols: cols.valueAsNumber });
        break;
      }
      case "text":
      case "notes":
      case "comment": {
        const text = input(
          kind === "notes" ? ui("演讲备注") : ui("文字"),
          kind === "notes" ? doc.slides[doc.selection.slide]?.notes || "" : "",
          true,
        );
        params = () => ({
          text: text.value,
          ...(kind === "text" ? { rect: [90, 110, 460, 85] } : {}),
        });
        break;
      }
      case "chart": {
        const type = choice(ui("图表类型"), [
          ["column", ui("柱形图")],
          ["bar", ui("条形图")],
          ["line", ui("折线图")],
          ["pie", ui("饼图")],
          ["doughnut", ui("圆环图")],
          ["area", ui("面积图")],
        ]);
        const data = input(
          ui("数据（可从电子表格粘贴，以制表符或逗号分隔）"),
          ui("类别,系列 1,系列 2\n一季度,8,12\n二季度,12,15"),
          true,
        );
        params = () => {
          const lines = data.value
            .trim()
            .split(/\r?\n/)
            .map((line) => line.split(/[\t,，]/).map((cell) => cell.trim()));
          const [head, ...rows] = lines;
          if (
            head.length < 2 ||
            !rows.length ||
            rows.some(
              (row) =>
                row.length !== head.length ||
                !row[0] ||
                row.slice(1).some((v) => !v || !Number.isFinite(Number(v))),
            )
          )
            throw Error(ui("请填写类别、系列名称和每个系列的数值。"));
          return {
            type: type.value,
            categories: rows.map((r) => r[0]),
            series: head
              .slice(1)
              .map((name, i) => ({ name, values: rows.map((r) => Number(r[i + 1])) })),
          };
        };
        break;
      }
      case "transition":
      case "animation": {
        const animation = kind === "animation";
        const effect = choice(
          animation ? ui("对象动画") : ui("幻灯片切换"),
          animation
            ? [
                ["appear", ui("出现")],
                ["fade", ui("淡入")],
                ["flyIn", ui("飞入")],
                ["wipe", ui("擦除")],
                ["zoom", ui("缩放")],
              ]
            : [
                ["none", ui("无")],
                ["fade", ui("淡化")],
                ["push", ui("推进")],
                ["wipe", ui("擦除")],
                ["split", ui("分割")],
                ["morph", ui("平滑")],
              ],
        );
        const duration = number(ui("持续时间（秒）"), 0.6, 0, 60, 0.1);
        const start = animation
          ? choice(ui("开始方式"), [
              ["onClick", ui("单击时")],
              ["withPrevious", ui("与上一动画同时")],
              ["afterPrevious", ui("上一动画之后")],
            ])
          : null;
        params = () => ({
          duration: Math.round(duration.valueAsNumber * 1000),
          ...(animation ? { effect: effect.value, start: start.value } : { kind: effect.value }),
        });
        break;
      }
      case "office": {
        const format = choice(ui("文件格式"), [
          ["ppt", ui("PowerPoint 97–2003 演示文稿（.ppt）")],
          ["pps", ui("PowerPoint 97–2003 放映（.pps）")],
          ["pot", ui("PowerPoint 97–2003 模板（.pot）")],
          ["ppsx", ui("PowerPoint 放映（.ppsx）")],
          ["potx", ui("PowerPoint 模板（.potx）")],
          ["odp", ui("OpenDocument 演示文稿（.odp）")],
          ["otp", ui("OpenDocument 模板（.otp）")],
        ]);
        params = () => ({ format: format.value });
        break;
      }
      case "pdf": {
        const layout = choice(ui("页面内容"), [
          ["slides", ui("幻灯片")],
          ["notes", ui("备注页")],
          ["handouts", ui("讲义")],
        ]);
        const each = choice(
          ui("每页幻灯片数"),
          [1, 2, 3, 4, 6, 9].map((n) => [n, ui("{0} 张", n)]),
          3,
        );
        each.parentElement.hidden = true;
        layout.onchange = () => {
          each.parentElement.hidden = layout.value !== "handouts";
        };
        const paper = choice(ui("纸张"), [
          ["a4", "A4"],
          ["a3", "A3"],
          ["letter", "Letter"],
          ["legal", "Legal"],
        ]);
        const range = input(ui("页码范围（留空以导出全部）"));
        range.placeholder = "1-3, 5";
        const hidden = tick(ui("包括隐藏的幻灯片"), false);
        params = () => ({
          layout: layout.value,
          perPage: Number(each.value),
          paper: paper.value,
          includeHidden: hidden.checked,
          textLayer: true,
          ...(range.value.trim() ? { slides: range.value.trim() } : {}),
        });
        break;
      }
      case "footer": {
        const footer = input(ui("页脚文字"));
        const date = input(ui("固定日期"));
        const slideNumber = tick(ui("显示幻灯片编号"), true),
          hide = tick(ui("标题幻灯片中不显示"), true),
          all = tick(ui("应用到所有幻灯片"), true);
        params = () => ({
          footer: Boolean(footer.value),
          footerText: footer.value,
          date: Boolean(date.value),
          dateText: date.value,
          slideNumber: slideNumber.checked,
          hideOnTitle: hide.checked,
          all: all.checked,
        });
        break;
      }
      case "action": {
        const action = choice(ui("单击对象时"), [
          ["next", ui("下一张")],
          ["previous", ui("上一张")],
          ["first", ui("第一张")],
          ["last", ui("最后一张")],
          ["slide", ui("指定幻灯片")],
          ["endShow", ui("结束放映")],
          ["none", ui("无动作")],
        ]);
        const target = choice(ui("转到"), slideOptions);
        target.parentElement.hidden = true;
        action.onchange = () => {
          target.parentElement.hidden = action.value !== "slide";
        };
        params = () => ({
          on: "click",
          action: action.value,
          ...(action.value === "slide" ? { slide: Number(target.value) } : {}),
        });
        break;
      }
      case "setup": {
        const { settings: values, shows } = await showDetails(client);
        const type = choice(
          ui("放映类型"),
          [
            ["speaker", ui("演讲者放映")],
            ["browsed", ui("观众自行浏览")],
            ["kiosk", ui("展台浏览")],
          ],
          values.showType,
        );
        const which = choice(
          ui("放映幻灯片"),
          [
            ["all", ui("全部")],
            ["range", ui("指定页码")],
            ["custom", ui("自定义放映")],
          ],
          values.customShow ? "custom" : values.range ? "range" : "all",
        );
        const from = number(ui("从第几张开始"), values.range?.[0] || 1, 1, doc.slides.length);
        const to = number(
          ui("到第几张结束"),
          values.range?.[1] || doc.slides.length,
          1,
          doc.slides.length,
        );
        const name = choice(
          ui("自定义放映名称"),
          shows.map((show) => [show.name, show.name]),
          values.customShow || shows[0]?.name,
        );
        const sync = () => {
          from.parentElement.hidden = to.parentElement.hidden = which.value !== "range";
          name.parentElement.hidden = which.value !== "custom";
        };
        which.onchange = sync;
        sync();
        const loop = tick(ui("循环放映，按 Esc 终止"), values.loopUntilEsc);
        type.onchange = () => {
          if (type.value === "kiosk") loop.checked = true;
        };
        const timings = tick(ui("使用排练计时"), values.useTimings),
          noNarration = tick(ui("放映时不加旁白"), values.withoutNarration),
          noAnimation = tick(ui("放映时不加动画"), values.withoutAnimation),
          controls = tick(ui("显示媒体控件"), values.showMediaControls);
        params = () => {
          if (which.value === "range" && from.valueAsNumber > to.valueAsNumber)
            throw Error(ui("结束页须在起始页之后。"));
          if (which.value === "custom" && !name.value.trim())
            throw Error(ui("请输入已定义的放映名称。"));
          const range =
            which.value === "range"
              ? { custom: "", from: from.valueAsNumber, to: to.valueAsNumber }
              : which.value === "custom"
                ? { custom: name.value.trim() }
                : { all: true };
          return {
            type: type.value,
            loop: loop.checked,
            useTimings: timings.checked,
            noNarration: noNarration.checked,
            noAnimation: noAnimation.checked,
            showMediaControls: controls.checked,
            ...range,
          };
        };
        break;
      }
      case "custom": {
        const { shows } = await showDetails(client);
        const existing = choice(ui("放映方案"), [
          ["", ui("新建自定义放映")],
          ...shows.map((s) => [s.name, s.name]),
        ]);
        const name = input(ui("放映名称"));
        const separator = uiLocale === "zh" ? "，" : ", ";
        const pages = input(ui("按放映顺序输入页码"), doc.slides.map((s) => s.index + 1).join(separator));
        existing.onchange = () => {
          const saved = shows.find((show) => show.name === existing.value);
          name.value = saved?.name || "";
          pages.value = (
            saved
              ? saved.slides.map((id) => doc.slides.findIndex((slide) => slide.id === id) + 1)
              : doc.slides.map((s) => s.index + 1)
          ).join(separator);
        };
        root.append(element("small", slideOptions.map(([, label]) => label).join("　·　")));
        const start = tick(ui("立即放映"), false);
        params = () => {
          const indexes = pages.value
            .trim()
            .split(/[,，、\s]+/)
            .map((v) => Number(v) - 1);
          if (
            !name.value.trim() ||
            !indexes.length ||
            indexes.some((i) => !Number.isInteger(i) || i < 0 || i >= doc.slides.length)
          )
            throw Error(ui("请输入放映名称和有效页码。"));
          return { name: name.value.trim(), slides: indexes };
        };
        root.afterSave = async () => {
          if (start.checked) await run("show.start", { custom: name.value.trim() });
        };
        break;
      }
      default:
        return;
    }
    const submit = element("button", ui("确定"));
    submit.type = "button";
    submit.className = "primary field-submit";
    submit.onclick = async () => {
      if (
        ![...root.querySelectorAll("input")].every(
          (i) => i.parentElement.hidden || i.reportValidity(),
        )
      )
        return;
      submit.disabled = true;
      try {
        if (kind === "office") {
          submit.textContent = ui("正在转换…");
          const snapshot = await client.execute("file.saveBytes", { format: "pptx" });
          await exportOffice(params().format, fromBase64(snapshot.data));
        } else await run(id, params());
        close();
        await root.afterSave?.();
        focus();
      } catch (issue) {
        onError(issue);
      } finally {
        submit.disabled = false;
        submit.textContent = ui("确定");
      }
    };
    root.append(submit);
    modal(title, root);
  }

  return async () => {
    const enabled = new Map((await client.commands()).map((c) => [c.id, c.enabled]));
    const root = element("div");
    root.className = "command-menu";
    const search = element("input");
    search.type = "search";
    search.placeholder = ui("搜索命令");
    search.setAttribute("aria-label", ui("搜索命令"));
    root.append(search);
    const groups = [];
    for (const [name, commands] of actions) {
      const section = element("section"),
        grid = element("div");
      grid.className = "command-grid";
      section.append(element("h3", name), grid);
      for (const [label, id, options] of commands) {
        const button = element("button", label);
        button.type = "button";
        button.disabled = !enabled.get(id);
        button.onclick = async () => {
          try {
            if (typeof options === "string") await configure(label, id, options);
            else {
              close();
              await run(id, options);
            }
          } catch (issue) {
            onError(issue);
          }
        };
        grid.append(button);
      }
      root.append(section);
      groups.push(section);
    }
    search.oninput = () => {
      const query = searchText(search.value.trim());
      for (const section of groups) {
        const buttons = [...section.querySelectorAll("button")];
        for (const b of buttons) b.hidden = !searchText(b.textContent).includes(query);
        section.hidden = buttons.every((b) => b.hidden);
      }
    };
    modal(ui("常用命令"), root);
    search.focus();
  };
}
