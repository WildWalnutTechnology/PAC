import { local } from "./i18n.js";

// Xpra opens nested menus on hover and closes every menu on an anchor click.
// On a touch screen let a tap toggle a branch. Leave leaf actions to Xpra.
function installTouchMenus(bar, local) {
  if (!matchMedia("(pointer: coarse)").matches) return;
  // This Xpra client polls navigator.clipboard on every mouse down and up,
  // which blocks WebKit on a Paste prompt. Keep explicit paste in launch.js.
  if (typeof window.XpraClient?.prototype?._poll_clipboard === "function") {
    window.XpraClient.prototype._poll_clipboard = () => {};
  }
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "pac-window-toggle";
  toggle.setAttribute("aria-label", local("Window controls"));
  const pan = document.createElement("button");
  pan.type = "button";
  pan.className = "pac-window-pan";
  pan.textContent = local("Pan");
  pan.setAttribute("aria-pressed", "false");
  bar.prepend(toggle, pan);
  // Xpra listens on the parent screen for both mouse and clipboard events.
  // A tap on local tools must not click the app underneath or invoke Paste.
  for (const type of ["mousedown", "mouseup", "mousemove", "wheel", "click"]) {
    bar.addEventListener(type, (event) => {
      if (type === "mousedown") event.preventDefault();
      event.stopPropagation();
    });
  }
  const closeMenus = (except) => {
    for (const menu of bar.querySelectorAll("ul.-visible")) {
      if (except && menu.contains(except)) continue;
      menu.classList.remove("-visible");
      menu.parentElement.classList.remove("-active");
    }
  };
  const expand = (open) => {
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "×" : "⋯";
    if (!open) closeMenus();
  };
  expand(false);
  // A fixed overlay can cover any native control. Move the collapsed handle
  // without forwarding the drag or its synthetic click to the remote window.
  let drag = null;
  let moved = false;
  toggle.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    moved = false;
    if (toggle.getAttribute("aria-expanded") === "true") return;
    drag = { id: event.pointerId, y: event.clientY, top: bar.getBoundingClientRect().top };
    toggle.setPointerCapture(event.pointerId);
  });
  toggle.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    const dy = event.clientY - drag.y;
    if (!moved && Math.abs(dy) < 6) return;
    moved = true;
    bar.style.setProperty("--pac-tool-y", (drag.top + dy) + "px");
  });
  toggle.addEventListener("lostpointercapture", (event) => {
    if (drag?.id === event.pointerId) drag = null;
  });
  toggle.addEventListener("click", (event) => {
    if (moved && event.detail) return;
    expand(toggle.getAttribute("aria-expanded") !== "true");
  });
  const input = document.getElementById("pasteboard");
  if (input) {
    const keyboard = document.createElement("button");
    keyboard.type = "button";
    keyboard.className = "pac-window-keyboard";
    keyboard.textContent = local("Keys");
    keyboard.setAttribute("aria-label", local("On-screen keyboard"));
    keyboard.setAttribute("aria-pressed", "false");
    pan.after(keyboard);
    input.autocapitalize = "off";
    input.spellcheck = false;
    input.setAttribute("autocorrect", "off");
    // Xpra's desktop blur handler immediately focuses the off-screen input again.
    input.addEventListener("blur", (event) => {
      event.stopImmediatePropagation();
      keyboard.setAttribute("aria-pressed", "false");
    }, true);
    keyboard.addEventListener("click", () => {
      const open = keyboard.getAttribute("aria-pressed") !== "true";
      input.blur();
      if (open) {
        input.focus({ preventScroll: true });
        keyboard.setAttribute("aria-pressed", String(document.activeElement === input));
      }
      expand(false);
    });
  }
  // Native dialogs have a minimum footprint. Xpra uses #screen for sizing and
  // adds the document scroll offset to pointer coordinates, including taps.
  pan.addEventListener("click", () => {
    const active = document.documentElement.toggleAttribute("data-pac-window-pan");
    pan.setAttribute("aria-pressed", String(active));
    if (!active) window.scrollTo(0, 0);
    expand(false);
    window.dispatchEvent(new Event("resize"));
  });
  document.addEventListener("pointerdown", (event) => {
    if (!bar.contains(event.target) && toggle.getAttribute("aria-expanded") === "true") expand(false);
  });
  bar.addEventListener("mouseenter", (event) => {
    if (event.isTrusted && event.target.matches(".Menu ul li")) event.stopPropagation();
  }, true);
  bar.addEventListener("click", (event) => {
    const link = event.target.closest(".Menu li > a");
    const menu = link?.parentElement.querySelector(":scope > ul");
    if (!menu) return;
    event.preventDefault();
    event.stopPropagation();
    const open = !menu.classList.contains("-visible");
    closeMenus(link);
    if (open) {
      menu.classList.remove("-hide", "-animating");
      menu.classList.add("-visible");
      link.parentElement.classList.add("-active");
    }
  }, true);
  if (Math.min(window.screen.width, window.screen.height) <= 500) {
    toggle.remove();
    installPhoneTools(bar, local, closeMenus);
  }
}

function toolIcon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", "controls.svg#" + name);
  svg.append(use);
  return svg;
}

// Xpra needs the original screen origin for its pointer coordinates. Keep the
// tools outside the canvas and let Xpra resize the session into the free area.
function installPhoneTools(bar, local, closeMenus) {
  const screen = document.getElementById("screen");
  // Everything's image installs the selection bridge. The VLC image opens with
  // sharing enabled. Leave an unrecognized session with generic controls.
  const media =
    !document.querySelector('script[src="selections.js"]') &&
    new URLSearchParams(location.search).get("sharing") === "true";
  document.documentElement.dataset.pacNative = media ? "media" : "files";
  const el = (tag, cls) => {
    const node = document.createElement(tag);
    node.className = cls;
    return node;
  };
  const button = (icon, label, run) => {
    const node = el("button", "pac-native-button");
    node.type = "button";
    node.setAttribute("aria-label", label);
    node.title = label;
    if (icon) node.append(toolIcon(icon));
    else node.textContent = label;
    node.onclick = run;
    return node;
  };
  const rail = el("div", "pac-native-tools");
  rail.setAttribute("role", "toolbar");
  rail.setAttribute(
    "aria-label",
    media ? local("Playback") : bar.getAttribute("aria-label"),
  );
  const sheet = el("dialog", "pac-native-sheet");
  const title = el("h2", "pac-native-title");
  title.id = "pac-tools-title";
  const controls = el("div", "pac-native-system");
  const rows = el("div", "pac-native-rows");
  const close = () => sheet.close();
  sheet.setAttribute("aria-labelledby", title.id);
  sheet.append(title, button("close", local("Close"), close), controls, rows);
  sheet.onclick = (e) => {
    if (e.target !== sheet) return;
    const box = sheet.getBoundingClientRect();
    if (e.clientY < box.top || e.clientX < box.left || e.clientX > box.right) close();
  };
  let startY;
  title.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    startY = e.clientY;
    title.setPointerCapture(e.pointerId);
  };
  title.onpointermove = (e) => {
    if (title.hasPointerCapture(e.pointerId))
      sheet.style.translate = "0 " + Math.max(0, e.clientY - startY) + "px";
  };
  title.onpointerup = (e) => {
    if (title.hasPointerCapture(e.pointerId) && e.clientY - startY > 64) close();
  };
  title.onlostpointercapture = () => (sheet.style.translate = "");
  sheet.onclose = () => closeMenus();
  for (const node of [sheet, rail]) {
    for (const type of ["keydown", "keyup", "click"]) {
      node.addEventListener(type, (e) => e.stopPropagation());
    }
  }
  document.body.append(rail, sheet);
  controls.append(bar);
  bar.classList.add("noDrag");
  // Native dialogs and the upload picker live outside our modal. Return control
  // to the desktop before Xpra handles a leaf command.
  bar.addEventListener(
    "click",
    (event) => {
      const item = event.target.closest(".Menu ul li");
      if (item && !item.querySelector(":scope > ul")) close();
    },
    true,
  );

  const pan = bar.querySelector(".pac-window-pan");
  const keyboard = bar.querySelector(".pac-window-keyboard");
  const pointer = button("pointer", local("Right-click next tap"), () => {
    pointer.setAttribute("aria-pressed", String(pointer.getAttribute("aria-pressed") !== "true"));
  });
  pointer.setAttribute("aria-pressed", "false");
  // Preserve Xpra's targeting, read-only checks and scroll offset. Change only
  // the next primary down/up pair on the remote canvas.
  let rightClick = false;
  for (const type of ["mousedown", "mouseup"]) {
    screen.addEventListener(
      type,
      (event) => {
        if (event.button !== 0 || !event.target.closest("div.window canvas")) return;
        if (type === "mousedown") rightClick = pointer.getAttribute("aria-pressed") === "true";
        if (!rightClick) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        event.target.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            button: 2,
            buttons: type === "mousedown" ? 2 : 0,
            clientX: event.clientX,
            clientY: event.clientY,
          }),
        );
        if (type === "mouseup") {
          rightClick = false;
          pointer.setAttribute("aria-pressed", "false");
        }
      },
      true,
    );
  }
  const upload = button("upload", local("Upload file"), () => {
    const client = window.client;
    if (
      client?.connected &&
      !client.server_readonly &&
      client.file_transfer &&
      client.remote_file_transfer
    )
      document.getElementById("upload")?.click();
    else
      document.dispatchEvent(
        new CustomEvent("pac-open-error", {
          detail: local("File transfer is unavailable for this session."),
        }),
      );
  });
  pan.setAttribute("aria-label", local("Zoom and pan"));
  pan.replaceChildren(toolIcon("zoom"));
  // Prevent the browser's default focus change from blurring the input before
  // the keyboard button has read its current state.
  keyboard?.addEventListener("mousedown", (event) => event.preventDefault());
  keyboard?.addEventListener(
    "click",
    (event) => {
      if (!window.client?.connected || window.client.server_readonly)
        event.stopImmediatePropagation();
    },
    true,
  );
  keyboard?.replaceChildren(toolIcon("keyboard"));
  const mouseTools = [pointer, pan, keyboard, upload].filter(Boolean);
  if (media) {
    const buttons = el("div", "pac-native-input");
    buttons.append(...mouseTools);
    buttons.addEventListener("click", close, true);
    controls.prepend(buttons);
  } else rail.append(...mouseTools);

  // Invoke the same shortcuts as a hardware keyboard in VLC's Qt interface.
  // Xpra exposes no playlist, track list, current speed or playback position.
  const shortcut = (key, modifier) => () => {
    close();
    const client = window.client;
    if (
      !client?.connected ||
      client.server_readonly ||
      !client.capture_keyboard ||
      !client.topwindow
    )
      return;
    const ctrl = modifier === "control";
    const init = {
      key,
      keyCode: { " ": 32, "[": 219, "]": 221, "=": 187 }[key] ?? key.toUpperCase().charCodeAt(0),
      ctrlKey: ctrl && !client.swap_keys,
      metaKey: ctrl && client.swap_keys,
      shiftKey: modifier === "shift",
      bubbles: true,
      cancelable: true,
    };
    // On Apple keyboards Xpra itself releases a Meta shortcut immediately.
    const types =
      init.metaKey && window.Utilities?.isMacOS?.() ? ["keydown"] : ["keydown", "keyup"];
    for (const type of types) document.dispatchEvent(new KeyboardEvent(type, init));
  };
  const show = (label, system, actions) => () => {
    title.textContent = label;
    controls.hidden = !system;
    rows.replaceChildren(
      ...actions.map(([text, key, mod]) => button(null, text, shortcut(key, mod))),
    );
    sheet.showModal();
    sheet.scrollTop = 0;
  };
  if (media) {
    const tracks = local("Audio and subtitles");
    const speed = local("Playback speed");
    rail.append(
      button("playlist", local("Playlist"), shortcut("l", "control")),
      button(
        "subtitles",
        tracks,
        show(tracks, false, [
          [local("Next audio track"), "b"],
          [local("Next subtitle track"), "v"],
          [local("Toggle subtitles"), "v", "shift"],
        ]),
      ),
      button("play-pause", local("Play or pause"), shortcut(" ")),
      button(
        "speed",
        speed,
        show(speed, false, [
          [local("Slower"), "["],
          [local("Faster"), "]"],
          [local("Normal speed"), "="],
        ]),
      ),
    );
  }
  const label = local("Window controls");
  const more = button(
    media ? "settings" : "more",
    label,
    show(
      label,
      true,
      media
        ? [
            [local("Open file"), "o", "control"],
            [local("Open network stream"), "n", "control"],
            [local("Convert and save"), "r", "control"],
          ]
        : [],
    ),
  );
  more.setAttribute("aria-haspopup", "dialog");
  rail.append(more);
  document.addEventListener("connection-lost", close);
  window.dispatchEvent(new Event("resize"));
}

// PAC owns the session controls around the native program's unmodified canvas.
function installWindowChrome() {
  const bar = document.querySelector("#float_menu");
  if (!bar) return;
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", local("Remote window controls"));
  installTouchMenus(bar, local);
  const icons = {
    menu: ["menu", local("Window tools")],
    filter: ["windows", local("Application windows")],
    fullscreen: ["maximize", local("Enter fullscreen")],
    fullscreen_exit: ["minimize", local("Exit fullscreen")],
    volume_off: ["sound-off", local("Enable sound")],
    volume_mute: ["sound-off", local("Enable sound")],
    volume_down: ["sound-on", local("Mute sound")],
    volume_up: ["sound-on", local("Mute sound")],
  };
  for (const link of bar.querySelectorAll(".Menu > li > a")) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(svg.namespaceURI, "use");
    svg.append(use);
    link.prepend(svg);
    function update() {
      const item = icons[link.dataset.icon];
      link.toggleAttribute("data-pac-tool", Boolean(item));
      svg.style.display = item ? "" : "none";
      if (!item) return;
      use.setAttribute("href", "controls.svg#" + item[0]);
      link.setAttribute("aria-label", item[1]);
      link.title = item[1];
    }
    update();
    new MutationObserver(update).observe(link, {
      attributes: true,
      attributeFilter: ["data-icon"],
    });
  }
  bar.addEventListener("keyup", (event) => event.stopPropagation());
  bar.addEventListener("keydown", (event) => {
    const link = event.target.closest("a");
    if (!link) return;
    event.stopPropagation();
    const list = link.parentElement.parentElement;
    const submenu = link.parentElement.querySelector(":scope > ul");
    const links = [...list.querySelectorAll(":scope > li > a")].filter((item) => item.offsetWidth);
    const topLevel = list.classList.contains("Menu");
    const key = event.key;
    if (key === "Tab") return;
    if (key === "Escape" || (!topLevel && key === "ArrowLeft")) {
      event.preventDefault();
      const opener = list.parentElement.querySelector(":scope > a");
      for (const menu of bar.querySelectorAll("ul.-visible")) menu.classList.remove("-visible");
      (opener || document.querySelector("#pasteboard"))?.focus();
    } else if (
      submenu &&
      (key === "Enter" || key === " " || key === (topLevel ? "ArrowDown" : "ArrowRight"))
    ) {
      event.preventDefault();
      if (topLevel) link.click();
      else link.parentElement.dispatchEvent(new MouseEvent("mouseenter"));
      submenu.querySelector("a")?.focus();
    } else if ((topLevel ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]).includes(key)) {
      event.preventDefault();
      const step = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
      links[(links.indexOf(link) + links.length + step) % links.length]?.focus();
    } else if (key === " ") {
      event.preventDefault();
      link.click();
    }
  });
  for (const link of bar.querySelectorAll("#menu_list a")) {
    const label = link.textContent.trim();
    const translated = local(label);
    if (translated !== label) link.textContent = translated;
  }

  const progress = document.getElementById("progress");
  const label = document.getElementById("progress-label");
  const details = document.getElementById("progress-details");
  if (!progress || !label || !details) return;
  const status = document.createElement("p");
  status.className = "pac-session-status";
  status.setAttribute("role", "status");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "pac-session-retry";
  retry.textContent = local("Reconnect");
  retry.onclick = () => location.reload();
  progress.append(status, retry);
  // The upstream details can contain the private gateway URL. Show an actionable status here.
  function updateStatus() {
    const failed = /fail|error|timed? ?out|disconnect|lost|denied|refused/i.test(label.textContent);
    status.textContent = failed
      ? local("Window disconnected")
      : local("Connecting to window…");
    retry.hidden = !failed;
  }
  updateStatus();
  new MutationObserver(updateStatus).observe(label, {
    childList: true,
    characterData: true,
    subtree: true,
  });
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", installWindowChrome, { once: true });
} else {
  installWindowChrome();
}
