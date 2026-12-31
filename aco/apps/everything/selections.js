// The PAC window acknowledges support before replacing Wine's normal file handler.
(() => {
  if (parent === window) return;
  const handshake = new MessageChannel();
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) =>
    part.toString(16).padStart(8, "0"),
  ).join("");
  const endpoint = "selections?view=" + id;
  let events;
  let lastActive = -Infinity;
  function activate() {
    if (!events || performance.now() - lastActive < 350) return;
    lastActive = performance.now();
    void fetch(endpoint, { method: "POST", headers: { "X-PAC-Input": "active-view" } }).catch(
      () => {},
    );
  }
  handshake.port1.onmessage = ({ data }) => {
    if (data === "open-failed") {
      document.dispatchEvent(
        new CustomEvent("pac-open-error", { detail: "无法在 PAC 打开此搜索结果。" }),
      );
      return;
    }
    if (data !== "ready" || events) return;
    events = new EventSource(endpoint);
    events.onmessage = (message) => handshake.port1.postMessage(JSON.parse(message.data));
    for (const event of ["focus", "pointerdown", "keydown"])
      window.addEventListener(event, activate, true);
  };
  window.parent.postMessage("pac.everything.selections", "*", [handshake.port2]);
  window.addEventListener(
    "pagehide",
    () => {
      events?.close();
      for (const event of ["focus", "pointerdown", "keydown"])
        window.removeEventListener(event, activate, true);
      handshake.port1.close();
    },
    { once: true },
  );
})();
