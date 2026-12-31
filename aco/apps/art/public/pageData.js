export const MAX_PAGES = 32;
export const MAX_COMMENTS = 240;
export const MAX_POSTS = 100;
export const POST_LENGTH = 2000;
export const pendingJob = (m) => ["pending", "paused", "submitting"].includes(m.job?.state);

export function initPages(doc) {
  doc.pageId ??= "main";
  doc.pages ??= [{ id: "main", title: "页面 1", comments: [] }];
  for (const m of doc.messages) if (pendingJob(m)) m.pageId ??= doc.pageId;
  return doc;
}

// Only the active page uses the top-level nodes and background. Move the arrays
// rather than copying them so a page change never doubles the project payload.
export function switchPage(doc, id) {
  if (id === doc.pageId) return false;
  const next = doc.pages.find((p) => p.id === id);
  if (!next) return false;
  const current = doc.pages.find((p) => p.id === doc.pageId);
  current.nodes = doc.nodes;
  current.background = doc.background;
  doc.pageId = id;
  doc.nodes = next.nodes;
  doc.background = next.background;
  delete next.nodes;
  delete next.background;
  return true;
}

export function createPage(doc, uid, source) {
  if (doc.pages.length >= MAX_PAGES) throw Error("每个项目最多 " + MAX_PAGES + " 个页面。");
  let index = doc.pages.length + 1;
  while (doc.pages.some((p) => p.title === "页面 " + index)) index++;
  const page = { id: uid(), title: "页面 " + index, nodes: [], background: "auto", comments: [] };
  if (source) {
    const original = source.id === doc.pageId ? doc : source;
    page.title = source.title.slice(0, 112) + " · 副本";
    page.background = original.background;
    page.nodes = structuredClone(original.nodes);
    for (const node of page.nodes) node.id = uid();
    // A saved revision is a detached snapshot of the current page.
    const anchor = doc.pages.includes(source) ? source : doc.pages.find((p) => p.id === doc.pageId);
    doc.pages.splice(doc.pages.indexOf(anchor) + 1, 0, page);
  } else doc.pages.push(page);
  return page;
}

export function deletePage(doc, id) {
  const index = doc.pages.findIndex((p) => p.id === id);
  if (index === -1) return;
  if (doc.pages.length === 1) throw Error("至少保留一个页面。");
  if (doc.messages.some((m) => m.pageId === id && pendingJob(m)))
    throw Error("此页仍有生成任务，请先等待任务完成或停止任务。");
  if (id === doc.pageId) switchPage(doc, (doc.pages[index + 1] ?? doc.pages[index - 1]).id);
  doc.pages.splice(index, 1);
}
