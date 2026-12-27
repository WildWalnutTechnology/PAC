const translations = {
  zh: {
    back: "服务器",
    title: "我的服务器",
    add: "添加服务器",
    save: "连接并保存",
    label: "服务器名称",
    placeholder: "例如，工作室的 Ubuntu",
    link: "一次性配对链接",
    intro: "保持本机 SSH 隧道连接。在服务器上运行 pnpm pair，粘贴 5 分钟内有效的完整链接。",
    guide: "如何连接远程服务器？",
    cancel: "取消",
    renew: "重新配对",
    remove: "移除服务器",
    clearing: "正在清除本机数据…",
    removeHint: "这会清除本机保存的连接和会话。服务器上的文件和任务将保留。",
    tunnel:
      "在本机终端运行以下命令，把 user@server 替换为你的 SSH 用户名和服务器地址。保持终端打开。",
    pair: "在服务器上进入 PAC 目录，运行 pnpm pair。链接仅用于配对，请勿分享。同机运行可以跳过 SSH。",
    port: "连接第二台服务器时，把命令中的第一个 13773 改为 23773，在第二台服务器上运行 PAC_LOCAL_PORT=23773 pnpm pair。",
    pending: "正在连接…",
    offline: "无法连接。请确认 ACO 和 SSH 隧道均在运行，然后重试。",
    expired: "配对链接或会话已失效。请在服务器重新运行 pnpm pair，再选择「重新配对」或粘贴新链接。",
    invalid: "请粘贴 pnpm pair 输出的完整链接，地址必须以 http://127.0.0.1: 开头。",
    name: "请填写服务器名称，不能使用链接。",
    storage: "无法读取服务器列表，请检查本机数据文件。",
    inUse: "此端口已添加。请从列表重新配对，或给另一台服务器指定不同的本地端口。",
    mismatch: "隧道连接到了另一台服务器。请先核对 SSH 地址和本地端口。",
  },
  en: {
    back: "Servers",
    title: "My servers",
    add: "Add server",
    save: "Connect and save",
    label: "Server name",
    placeholder: "My Ubuntu server",
    link: "One-time pairing link",
    intro:
      "Keep your SSH tunnel open. Run pnpm pair on your server and paste the full link within five minutes.",
    guide: "How do I connect to a remote server?",
    cancel: "Cancel",
    renew: "Pair again",
    remove: "Remove server",
    clearing: "Clearing local data…",
    removeHint:
      "This clears the connection and session on this device. Files and tasks on the server stay intact.",
    tunnel:
      "In a local terminal, replace user@server with your SSH username and host and run the command below. Leave the terminal open.",
    pair: "Run pnpm pair in the PAC folder on your server. Keep the link private. Skip SSH if ACO runs on this computer.",
    port: "For a second server, replace the first 13773 with 23773. Run PAC_LOCAL_PORT=23773 pnpm pair on that server.",
    pending: "Connecting…",
    offline: "Unable to connect. Check ACO and your SSH tunnel, then try again.",
    expired:
      "The link or session has expired. Run pnpm pair again on your server and paste a fresh link.",
    invalid: "Paste the full pnpm pair link. It must begin with http://127.0.0.1:.",
    name: "Enter a server name without links.",
    storage: "Could not read the local server list.",
    inUse: "This port is already saved. Pair again from your list or use a different local port.",
    mismatch: "This tunnel reaches a different server. Check the SSH address and local port.",
  },
};

const el = (id) => document.getElementById(id);
const api = window.pac;
const choose = (locale) => (locale === "zh" ? "zh" : "en");
let lang = choose(localStorage.getItem("language") || navigator.language.split("-")[0]);
let entries = [];
let pairing;
let removing;
let busy = false;
let error;
const t = (key) => translations[lang][key];

function status(key) {
  error = key;
  el("status").textContent = key ? t(key) : "";
  el("status").classList.toggle("error", !!key && key !== "pending");
}

function showForm(server) {
  pairing = server;
  el("label").value = server?.name ?? "";
  el("link").value = "";
  el("pair").hidden = false;
  el("saved").hidden = true;
  el("guide").open = false;
  status();
  render();
  if (entries.length) el(server ? "link" : "label").focus();
}

function button(text, action) {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = text;
  node.addEventListener("click", action);
  return node;
}

function row(item) {
  const line = document.createElement("div");
  line.className = "row";
  const open = button(item.name, () => connect(item.id));
  open.className = "open";
  const caption = document.createElement("small");
  caption.textContent = "127.0.0.1:" + item.port;
  open.append(caption);
  const renew = button(t("renew"), () => showForm(item));
  const remove = button("×", () => {
    removing = item;
    el("target").textContent = item.name;
    el("confirm").showModal();
  });
  remove.className = "remove";
  remove.title = t("remove");
  remove.setAttribute("aria-label", t("remove") + " " + item.name);
  line.append(open, renew, remove);
  return line;
}

function render() {
  document.documentElement.lang = lang;
  el("language").textContent = lang === "zh" ? "English" : "简体中文";
  for (const node of document.querySelectorAll("[data-t]")) node.textContent = t(node.dataset.t);
  el("title").textContent = t(el("pair").hidden ? "title" : pairing ? "renew" : "add");
  el("label").placeholder = t("placeholder");
  el("cancel").hidden = !entries.length;
  el("list").replaceChildren(...entries.map(row));
  status(error);
}

async function refresh() {
  const response = await api.list();
  if (response.error) {
    status(response.error);
    return;
  }
  entries = response.result;
  if (!entries.length) return showForm();
  el("link").value = "";
  el("pair").hidden = true;
  el("saved").hidden = false;
  el("guide").open = false;
  status();
  render();
}

async function connect(id, name, link) {
  if (busy) return;
  busy = true;
  status("pending");
  el("home").inert = true;
  const response = await api.open(id, name, link);
  el("home").inert = false;
  busy = false;
  if (response.error) {
    if (response.error === "expired") el("link").value = "";
    status(response.error);
    return;
  }
  el("link").value = "";
  el("current").textContent = response.result;
  el("bar").hidden = false;
  el("home").hidden = true;
}

document.body.classList.toggle("mac", api.mac);
el("pair").onsubmit = (event) => {
  event.preventDefault();
  connect(pairing?.id, el("label").value, el("link").value);
};
el("language").onclick = () => {
  lang = lang === "zh" ? "en" : "zh";
  localStorage.setItem("language", lang);
  render();
};
el("back").onclick = async () => {
  if (busy) return;
  busy = true;
  await api.back();
  el("bar").hidden = true;
  el("home").hidden = false;
  await refresh();
  busy = false;
};
el("cancel").onclick = refresh;
el("add").onclick = () => showForm();
el("keep").onclick = () => el("confirm").close();
el("confirm").oncancel = (event) => {
  if (busy) event.preventDefault();
};
el("forget").onclick = async () => {
  if (busy) return;
  busy = true;
  el("keep").disabled = true;
  el("forget").disabled = true;
  el("forget").textContent = t("clearing");
  const response = await api.remove(removing.id);
  el("keep").disabled = false;
  el("forget").disabled = false;
  el("forget").textContent = t("remove");
  el("confirm").close();
  busy = false;
  if (response.error) status(response.error);
  else await refresh();
};
render();
refresh();
