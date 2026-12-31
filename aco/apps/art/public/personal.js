import { $, $$, api, ask, button, dialog, esc, icon, isVideo, mediaURL, toast } from "./common.js";
import { highlightMedia, workUrl } from "./showcase.js";
import { fetchLibrary } from "./library.js";
import { upload } from "./render.js";
import { renderSchedules } from "./personalSchedules.js";
import { renderArti } from "./personalArti.js";

export { personalContext, rememberRequest, showAssistant, watchReview } from "./personalArti.js";

export async function renderPersonal(state, actions) {
  const root = $("#personal-page");
  if (!root) return;
  const part = state.page;
  const instance = state.caps?.agents?.find((a) => a.instanceId === state.draft.instanceId);
  const url =
    "api/personal/" +
    part +
    (part === "arti" && instance ? "?instanceId=" + encodeURIComponent(instance.instanceId) : "");
  const reload = () => root.isConnected && renderPersonal(state, actions);
  root.innerHTML = '<div class="personal-loading" role="status">正在加载…</div>';
  try {
    const doc = await api(url);
    if (!root.isConnected) return;
    let saving = false;
    async function save(update) {
      if (saving) throw Error("正在保存，请稍候。");
      saving = true;
      try {
        const result = await api(url, { method: "PUT", data: { ...doc, ...update, version: doc.version } });
        Object.assign(doc, result);
      } catch (error) {
        if (error.status !== 409) throw error;
        await reload();
        throw Error("资料已在其他窗口更新。请先复制未保存的内容，关闭窗口后重试。");
      } finally {
        saving = false;
      }
    }
    const context = { root, state, actions, doc, save, instance };
    if (part === "profile") return await renderProfile(context);
    if (part === "schedules") return renderSchedules(context);
    return renderArti(context);
  } catch (error) {
    if (!root.isConnected) return;
    root.innerHTML = `<div class="personal-loading">${esc(error.message)} <button class="secondary">重试</button></div>`;
    $("button", root).onclick = reload;
  }
}

const picker = '<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden>';
const avatar = (id) => (id ? `<img alt="头像" src="${mediaURL(id)}">` : icon("UserRound", 40));

async function profileImage(file) {
  if (!file?.type.startsWith("image/") || file.size > 10 * 1024 * 1024)
    throw Error("请选择不超过 10 MB 的图片。");
  const id = await upload(file);
  if (isVideo(id)) throw Error("请选择图片。");
  return id;
}

async function renderProfile({ root, state, doc, save, actions }) {
  const [library, { works: published }] = await Promise.all([fetchLibrary(state), api("api/works")]);
  const skills = library.filter((item) => item.type === "skill");
  if (!root.isConnected) return;
  const projects = state.projects.filter((p) => !p.archived);
  let tab = "works";
  function draw() {
    if (doc.version && root.isConnected) {
      state.profile = { name: doc.name, avatar: doc.avatar };
      const name = $(".art-account span");
      const picture = $(".art-account img");
      if (name) name.textContent = doc.name;
      if (picture) picture.src = doc.avatar ? mediaURL(doc.avatar) : "mark.webp";
    }
    const owned = published.filter((w) => w.mine);
    const works = [
      ...owned,
      ...doc.works
        .map((id) => projects.find((p) => p.id === id))
        .filter((p) => p && !owned.some((w) => w.project === p.id)),
    ];
    const isWork = tab === "works";
    const action = isWork ? "pick" : "create-skill";
    const add = isWork ? "发布作品" : "创建技能";
    root.innerHTML = `
      <div class="profile-cover">
        ${doc.cover ? `<img alt="个人封面" src="${mediaURL(doc.cover)}">` : '<img src="templates/tidal.webp" alt="">'}
        <button data-person="cover">${icon("Image", 16)} 更换封面</button>${picker}
      </div>
      <div class="profile-main">
        <div class="profile-bio">
          <button data-person="edit" class="profile-avatar" aria-label="编辑头像">${avatar(doc.avatar)}</button>
          <div class="profile-info">
            <h1>${esc(doc.name)}</h1>
            <div class="profile-stats" title="当前是个人工作区，未连接公开社区。">
              <button data-person="followers">0 关注者</button> · <button data-person="following">0 正在关注</button>
              · <span>0 技能使用</span> · <span>0 作品点赞</span>
            </div>
            ${doc.bio ? `<p>${esc(doc.bio)}</p>` : ""}
            ${doc.website ? `<a href="${esc(doc.website)}" target="_blank" rel="noopener noreferrer">${icon("Link2", 14)} ${esc(doc.website)}</a>` : ""}
          </div>
          <div class="profile-change">
            <button data-person="share" class="secondary" title="分享" aria-label="分享">${icon("Share2", 17)}</button>
            <button class="secondary" data-person="edit">${icon("Pencil", 14)}编辑资料</button>
          </div>
        </div>
        <div class="personal-tabs">
          <button data-person="works" aria-pressed="${isWork}">作品</button>
          <button data-person="skills" aria-pressed="${!isWork}">技能</button>
          <span class="spacer"></span>
          ${(isWork ? works : skills).length ? `<button data-person="${action}" class="primary">${icon("Plus", 16)}${add}</button>` : ""}
        </div>
        ${
          (isWork ? works : skills).length
            ? `<div class="profile-grid">${
                isWork
                  ? works.map((p) => (p.highlights ? publicationCard(p) : projectCard(p))).join("")
                  : skills
                      .map(
                        (item) =>
                          `<article><button class="personal-skill" data-person="skill" data-id="${esc(item.id)}">${icon("ScrollText", 22)}<strong>${esc(item.title)}</strong><p>${esc(item.prompt)}</p></button></article>`,
                      )
                      .join("")
              }</div>`
            : `<section class="personal-empty">${icon(isWork ? "Images" : "ScrollText", 52)}
            <h2>${isWork ? "发布我的第一件作品" : "创建我的第一个技能"}</h2>
            <button data-person="${action}" class="primary">${isWork ? "从项目挑选作品" : add}</button></section>`
        }
      </div>`;
    const cover = $(".profile-cover input", root);
    cover.onchange = async () => {
      if (!cover.files[0]) return;
      const btn = $("[data-person=cover]", root);
      btn.disabled = true;
      try {
        await save({ cover: await profileImage(cover.files[0]) });
        draw();
      } catch (error) {
        toast(error.message);
      } finally {
        btn.disabled = false;
        cover.value = "";
      }
    };
  }

  function publicationCard(work) {
    return `<article><a class="profile-publication" href="${esc(workUrl(work.id))}">
      ${highlightMedia(work.highlights[work.cover])}
      <span>${esc(work.title)}<small>${work.visibility === "private" ? "仅我可见" : "工作区可见"}</small></span>
    </a></article>`;
  }
  function projectCard(project, pick = false) {
    return `<article>
      <button class="profile-work" data-person="${pick ? "pick-project" : "open"}" data-id="${esc(project.id)}"
        ${pick ? `aria-pressed="${doc.works.includes(project.id)}"` : ""}>
        <div>${project.cover ? `<img loading="lazy" src="${mediaURL(project.cover)}" alt="">` : icon("LayoutTemplate", 28)}</div>
        <span>${esc(project.title)}</span>${pick ? icon("Check", 16) : ""}
      </button>
      ${pick ? "" : `<button data-person="remove" data-id="${esc(project.id)}" aria-label="从主页移除" title="从主页移除">${icon("X", 16)}</button>`}
    </article>`;
  }

  function chooseWorks() {
    if (!projects.length) {
      dialog(
        "从项目挑选作品",
        "<p>创建项目后，即可在个人主页展示作品。</p>",
        button("new", "Plus", "新建项目", "primary", true),
      );
      return;
    }
    const modal = dialog(
      "从项目挑选作品",
      `<p>仅在当前 PAC Art 主页展示。原项目和访问权限保持不变。</p>
       <div class="profile-grid profile-picker">${projects.map((p) => projectCard(p, true)).join("")}</div>`,
      `<button class="secondary" data-act="done">取消</button><button class="primary" data-submit>保存</button>`,
    );
    const pending = new Set(doc.works.filter((id) => projects.some((p) => p.id === id)));
    for (const btn of $$("[data-person=pick-project]", modal))
      btn.onclick = () => {
        const id = btn.dataset.id;
        if (pending.has(id)) pending.delete(id);
        else pending.add(id);
        btn.setAttribute("aria-pressed", String(pending.has(id)));
      };
    $("[data-submit]", modal).onclick = async (e) => {
      const submit = e.currentTarget;
      submit.disabled = true;
      try {
        await save({ works: [...pending] });
        if (submit.isConnected) modal.close();
        draw();
      } catch (error) {
        toast(error.message);
      } finally {
        submit.disabled = false;
      }
    };
  }

  function share() {
    const text = [doc.name, doc.bio, doc.website].filter(Boolean).join("\n");
    const modal = dialog(
      "分享个人资料",
      `<div class="personal-form">
      <textarea class="full-input" rows="6" readonly aria-label="个人资料">${esc(text)}</textarea>
      <p>可复制昵称、简介和个人网站。项目仅在你的 PAC Art 工作区展示。</p>
      </div>`,
      '<button class="primary" data-copy>复制资料</button>',
    );
    $("[data-copy]", modal).onclick = async () => {
      try {
        await navigator.clipboard.writeText(text);
        modal.close();
        toast("资料已复制。");
      } catch {
        $("textarea", modal).select();
        toast("请使用键盘快捷键复制所选资料。");
      }
    };
  }

  function edit() {
    const modal = dialog(
      "编辑资料",
      `<form class="personal-form">
      <div class="profile-change"><button type="button" class="profile-avatar" title="更换头像">${avatar(doc.avatar)}</button>${picker}
        <button type="button" class="secondary">更换头像</button></div>
      <label>昵称<input class="full-input" required maxlength="60" name="nickname" value="${esc(doc.name)}"></label>
      <label>个人简介<textarea class="full-input" rows="4" name="bio" maxlength="500" placeholder="介绍一下自己">${esc(doc.bio)}</textarea></label>
      <label>个人网站<input type="url" class="full-input" name="website" maxlength="300" placeholder="https://" value="${esc(doc.website)}"></label>
      </form>`,
      '<button class="secondary" data-act="done">取消</button><button class="primary" data-submit>保存</button>',
    );
    const form = $("form", modal),
      file = $("input[type=file]", form),
      submit = $("[data-submit]", modal);
    let avatarId = doc.avatar;
    for (const btn of $$(".profile-change button", form)) btn.onclick = () => file.click();
    file.onchange = async () => {
      if (!file.files[0]) return;
      submit.disabled = file.disabled = true;
      try {
        avatarId = await profileImage(file.files[0]);
        $(".profile-avatar", form).innerHTML = avatar(avatarId);
      } catch (error) {
        toast(error.message);
      } finally {
        submit.disabled = file.disabled = false;
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      submit.click();
    };
    submit.onclick = async () => {
      if (!form.reportValidity()) return;
      const { nickname, bio, website } = form.elements;
      submit.disabled = true;
      try {
        await save({
          name: nickname.value.trim(),
          bio: bio.value.trim(),
          website: website.value.trim(),
          avatar: avatarId,
        });
        if (submit.isConnected) modal.close();
        draw();
      } catch (error) {
        toast(error.message);
      } finally {
        submit.disabled = false;
      }
    };
  }
  root.onclick = async (event) => {
    const btn = event.target.closest("button[data-person]");
    if (!btn) return;
    const { person, id } = btn.dataset;
    try {
      if (person === "edit") return edit();
      if (person === "share") return share();
      if (person === "cover") return $(".profile-cover input", root).click();
      if (person === "pick") return chooseWorks();
      if (person === "open" || person === "create-skill") return await actions.run(person, btn, id);
      if (person === "skill") return await actions.run("apply-item", btn, id);
      if (person === "followers" || person === "following")
        return dialog(
          person === "followers" ? "关注者" : "正在关注",
          "<p>当前为个人工作区，未连接公开社区。</p>",
        );
      if (person === "remove") {
        if (!(await ask("从主页移除", "原项目将保留在项目列表。", undefined, "移除"))) return;
        await save({ works: doc.works.filter((key) => key !== id) });
      } else tab = person;
      draw();
    } catch (error) {
      toast(error.message);
    }
  };
  draw();
}
