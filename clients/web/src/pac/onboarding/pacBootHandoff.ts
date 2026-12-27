let dismiss: (() => void) | undefined;

export function retainPacBoot(root: HTMLElement) {
  const shell = root.querySelector<HTMLElement>("#boot-shell");
  if (!shell || !document.documentElement.hasAttribute("data-pac-boot")) return;

  // Move the splash outside the React root before React claims it.
  shell.dataset.pacBootOverlay = "waiting";
  const parent = root.parentElement;
  if (typeof parent?.moveBefore === "function") parent.moveBefore(shell, root.nextSibling);
  else root.after(shell);
  if (document.documentElement.hasAttribute("data-pac-remote-boot")) {
    // Loading surfaces keep this mark visible. An error, sign-in or the first frame
    // uncovers the renderer immediately, even if initialization failed along the way.
    shell.dataset.pacBootOverlay = "remote";
    return;
  }
  root.inert = true;

  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const spectrum = shell.querySelector("#pac-boot-spectrum");
  let ready = false;

  function close() {
    window.clearTimeout(deadline);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (dismiss === reveal) dismiss = undefined;
    shell?.remove();
    root.inert = false;
    delete root.dataset.pacSignInReveal;
  }

  function onVisibilityChange() {
    if (document.hidden && ready) close();
  }

  async function fade() {
    try {
      if (motion.matches || document.hidden) return;
      await Promise.allSettled(
        spectrum?.getAnimations().map((animation) => animation.finished) ?? [],
      );
      if (!shell?.isConnected || motion.matches || document.hidden) return;
      root.toggleAttribute("data-pac-sign-in-reveal", alignWithSignInMark(shell, root));
      shell.dataset.pacBootOverlay = "revealing";
      window.clearTimeout(deadline);
      deadline = window.setTimeout(close, 1000);
      await Promise.allSettled(shell.getAnimations().map((animation) => animation.finished));
    } finally {
      close();
    }
  }

  function reveal() {
    if (ready) return;
    ready = true;
    // The phone and connection screens already have their own live status and actions.
    if (window.__pacFormFactor === "phone" || root.querySelector("[data-pac-cloud-connection]"))
      return close();
    void fade();
  }

  // A late response gets a fresh budget for the reveal so it can finish without a cut.
  let deadline = window.setTimeout(close, 4000);
  document.addEventListener("visibilitychange", onVisibilityChange);
  dismiss = reveal;
}

function alignWithSignInMark(shell: HTMLElement, root: HTMLElement) {
  const start = shell.querySelector("#pac-boot-mark")?.getBoundingClientRect();
  const target = root.querySelector("[data-pac-sign-in-mark]")?.getBoundingClientRect();
  if (!start?.width || !target?.width) return false;

  const x = target.left + target.width / 2 - (start.left + start.width / 2);
  const y = target.top + target.height / 2 - (start.top + start.height / 2);
  shell.style.setProperty("--pac-boot-rise-x", `${x}px`);
  shell.style.setProperty("--pac-boot-rise-y", `${y}px`);
  shell.style.setProperty("--pac-boot-rise-scale", String(target.width / start.width));
  return true;
}

export function finishPacBoot() {
  dismiss?.();
}
