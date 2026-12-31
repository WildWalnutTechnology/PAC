(() => {
  void import("./chrome.js");
  const messages = import("./i18n.js");
  // Electron's Edit > Paste can deliver a paste event without a key event.
  // Use its text before sending the shortcut so the remote app gets this paste.
  const isRemoteInput = (event) =>
    event.target?.id === "pasteboard" &&
    window.client?.clipboard_enabled &&
    window.client.topwindow;
  let composing = false;
  let committedText = "";
  function handleShortcut(event) {
    if (!isRemoteInput(event)) return;
    if (
      composing ||
      event.isComposing ||
      event.keyCode === 229 ||
      ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "v") ||
      (event.shiftKey && event.key === "Insert")
    ) {
      event.stopImmediatePropagation();
    } else if (event.type === "keydown") {
      committedText = "";
    }
  }
  let pendingText = Promise.resolve();
  function enterText(method, text) {
    if (!text) return;
    pendingText = pendingText
      .then(async () => {
        const result = await fetch("input-text", {
          method: "POST",
          headers: { "X-PAC-Input": method, "Content-Type": "text/plain;charset=UTF-8" },
          body: text,
        });
        if (!result.ok) throw new Error();
      })
      .catch(() => showError("Could not enter text in this app."));
  }
  document.addEventListener("keydown", handleShortcut, true);
  document.addEventListener("keyup", handleShortcut, true);
  document.addEventListener(
    "paste",
    (event) => {
      if (!isRemoteInput(event) || !event.clipboardData?.types.includes("text/plain")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void enterText("paste", event.clipboardData.getData("text/plain"));
    },
    true,
  );
  // Let the local IME own candidate text and forward the committed characters exactly once.
  document.addEventListener(
    "compositionstart",
    (event) => {
      if (isRemoteInput(event)) composing = true;
    },
    true,
  );
  document.addEventListener(
    "compositionend",
    (event) => {
      if (!composing) return;
      composing = false;
      committedText = event.data;
      event.target.value = "";
      void enterText("compose", committedText);
    },
    true,
  );
  document.addEventListener(
    "input",
    (event) => {
      if (!isRemoteInput(event)) return;
      if (composing || event.isComposing || (committedText && event.data === committedText)) {
        event.stopImmediatePropagation();
        if (!composing) event.target.value = "";
      }
    },
    true,
  );

  async function showError(message) {
    const { local } = await messages;
    const notice = document.createElement("aside");
    notice.setAttribute("role", "alert");
    notice.className = "pac-open-error";
    notice.append(local(message));
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = local("Close");
    dismiss.onclick = () => notice.remove();
    notice.append(dismiss);
    document.body.append(notice);
  }
  document.addEventListener("pac-open-error", (event) => showError(event.detail));
  const url = new URL(window.location.href);
  const path = url.searchParams.get("pac_target");
  if (!path) return;
  // Leave the target on the first request only. A reconnect resumes the native session.
  url.searchParams.delete("pac_target");
  history.replaceState(null, "", url);
  async function openPath() {
    try {
      const result = await fetch("open-file", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-PAC-Open": "1" },
        body: JSON.stringify({ path }),
      });
      if (result.ok) return;
      const { fileError } = await messages;
      showError(fileError(await result.text()));
    } catch {
      showError("Could not open the file.");
    }
  }
  document.addEventListener("DOMContentLoaded", openPath, { once: true });
})();
