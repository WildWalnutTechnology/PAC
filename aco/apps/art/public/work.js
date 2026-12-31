import { $, api, storage } from "./common.js";
import { mountShowcase } from "./showcase.js";
const root = $("#work-view");
const id = new URL(location.href).searchParams.get("id");
const theme = storage.get("theme", "system");
document.documentElement.dataset.theme =
  theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme:dark)").matches)
    ? "dark"
    : "light";
try {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id || "")) throw Error("作品链接无效。");
  const work = await api("api/works/" + id);
  document.title = work.title + " · PAC Art";
  mountShowcase(root, work);
} catch (err) {
  root.textContent = err.message;
  const a = document.createElement("a");
  a.href = "./";
  a.textContent = "返回 PAC Art";
  root.append(a);
}
