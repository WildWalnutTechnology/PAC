import { $, api, download, esc, icon, isVideo, mediaURL, toast } from "./common.js";

export function workUrl(id) {
  const url = new URL("work.html", location.href);
  url.searchParams.set("id", id);
  return url.href;
}
export const highlightMedia = (row, full = false) => {
  const src = esc(row.src || mediaURL(row.asset));
  return isVideo(row.asset)
    ? '<video playsinline preload="metadata" ' + (full ? "controls" : "muted") + ' src="' + src + '"></video>'
    : '<img src="' + src + '" alt="作品亮点">';
};

async function offline(work) {
  let bytes = 0;
  const figures = [];
  const order = [work.cover, ...work.highlights.map((_, i) => i).filter((i) => i !== work.cover)];
  for (const i of order) {
    const row = work.highlights[i];
    const blob = row.blob || (await (await api(mediaURL(row.asset), { raw: true })).blob());
    bytes += blob.size;
    if (bytes > 64 * 1024 * 1024) throw Error("离线作品集超过 64 MB，请减少亮点或单独下载原片。");
    const src = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(Error("素材读取失败。"));
      reader.readAsDataURL(blob);
    });
    figures.push("<figure>" + highlightMedia({ ...row, src }, true) + "</figure>");
  }
  const title = esc(work.title);
  const html =
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; img-src data:; media-src data:; style-src &#39;unsafe-inline&#39;">' +
    "<title>" +
    title +
    "</title><style>body{max-width:1120px;margin:5vw auto;padding:24px;font:16px/1.6 -apple-system,BlinkMacSystemFont,sans-serif;color:#202023;background:#fafafa;overflow-wrap:anywhere}figure{margin:1.5rem 0}img,video{width:100%;max-height:88vh;object-fit:contain;border-radius:12px;background:#eee}header{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #ddd}p{white-space:pre-wrap}small{color:#777}h1{line-height:1.2}</style></head><body><header><h1>" +
    title +
    "</h1><small>PAC Art</small></header><p>" +
    esc(work.description) +
    "</p>" +
    figures.join("") +
    "</body></html>";
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  download(url, work.title.replace(/[\\/:*?"<>|]/g, "-") + ".html");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function mountShowcase(root, work, preview = false) {
  let current = work.cover;
  root.innerHTML = `<section class="work-show">
     <header><div><h1>${esc(work.title)}</h1><p>${esc(work.description)}</p></div>
      <div class="work-controls">
       ${!preview && work.mine ? '<button class="secondary" data-save-work>下载离线作品集</button>' : ""}
       ${!preview && work.remix ? '<button class="primary" data-remix>' + icon("Copy", 15) + "二次创作</button>" : ""}
      </div>
     </header>
     <div class="work-display" tabindex="0" aria-label="作品预览，左右键切换亮点">
       <div class="work-current"></div>
       ${work.highlights.length > 1 ? '<button aria-label="上一个亮点" data-step="-1">' + icon("ChevronLeft") + '</button><button aria-label="下一个亮点" data-step="1">' + icon("ChevronRight") + "</button>" : ""}
     </div>
     <footer><div class="work-strip">${work.highlights.map((h, i) => '<button data-highlight="' + i + '" aria-label="查看亮点 ' + (i + 1) + '">' + highlightMedia(h) + "</button>").join("")}</div>
       <output></output></footer>
   </section>`;
  const show = (i) => {
    const stage = $(".work-current", root);
    $("video", stage)?.pause();
    current = (i + work.highlights.length) % work.highlights.length;
    stage.innerHTML = highlightMedia(work.highlights[current], true);
    $("output", root).textContent = current + 1 + " / " + work.highlights.length;
    for (const b of root.querySelectorAll("[data-highlight]")) {
      b.setAttribute("aria-pressed", String(Number(b.dataset.highlight) === current));
      if (b.getAttribute("aria-pressed") === "true")
        b.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };
  show(current);
  root.onkeydown = (e) => {
    if (e.target.tagName === "VIDEO" || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    show(current + (e.key === "ArrowLeft" ? -1 : 1));
  };
  root.onclick = async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.step) return show(current + Number(b.dataset.step));
    if (b.dataset.highlight !== undefined) return show(Number(b.dataset.highlight));
    try {
      b.disabled = true;
      if (b.hasAttribute("data-save-work") && work.mine) await offline(work);
      if (b.hasAttribute("data-remix") && work.remix && !preview) {
        const copy = await api("api/works/" + work.id + "/remix", {
          method: "POST",
          data: { version: work.version },
        });
        const url = new URL("./", location.href);
        url.searchParams.set("pac_target", copy.id);
        location.assign(url.href);
      }
    } catch (err) {
      toast(err.message);
    } finally {
      b.disabled = false;
    }
  };
}
