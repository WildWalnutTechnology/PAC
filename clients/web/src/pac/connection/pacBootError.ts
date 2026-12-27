import { htmlLanguageTag, resolvePacUiLocale } from "@t3tools/pac-contracts";
import { preferredSystemLanguages } from "./bootLanguage";
import { bootMessages } from "./bootMessages";
import "./recoveryScreen.css";
import "./pacBootError.css";

export function pacBootErrorCopy(language = "system") {
  const native = preferredSystemLanguages();
  const locale = resolvePacUiLocale(
    language,
    native?.length ? native : (navigator.languages ?? [navigator.language]),
  );
  const copy = bootMessages[locale];
  return {
    ...copy,
    lang: htmlLanguageTag(locale),
    downloading: (percent: number) => copy.downloading.replace("{0}", String(percent)),
  };
}

export function showPacBootError(
  shell: HTMLElement,
  parts: {
    message: HTMLElement;
    actions: HTMLElement;
    updateNote: HTMLElement;
    details: HTMLElement;
    copyDetails: HTMLButtonElement;
    status: HTMLElement;
  },
  copy: ReturnType<typeof pacBootErrorCopy>,
) {
  const { message, actions, updateNote, details: report, copyDetails, status } = parts;
  const screen = document.createElement("main");
  screen.id = "pac-boot-error";
  screen.setAttribute("data-pac-recovery", "");
  screen.lang = copy.lang;

  const artwork = document.createElement("div");
  artwork.setAttribute("data-pac-recovery-artwork", "");
  artwork.setAttribute("aria-hidden", "true");
  const viewport = document.createElement("div");
  viewport.setAttribute("data-pac-recovery-viewport", "");
  const frame = document.createElement("div");
  frame.setAttribute("data-pac-recovery-frame", "");
  const anchor = document.createElement("div");
  anchor.setAttribute("data-pac-recovery-anchor", "");
  anchor.setAttribute("aria-hidden", "true");
  const content = document.createElement("div");
  content.setAttribute("data-pac-recovery-content", "");

  const details = document.createElement("dialog");
  details.setAttribute("aria-labelledby", "pac-boot-error-report-title");
  const title = document.createElement("h2");
  title.id = "pac-boot-error-report-title";
  title.textContent = copy.report;
  const privacy = document.createElement("p");
  privacy.textContent = copy.privacy;
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = copy.close;
  close.addEventListener("click", () => details.close());
  const footer = document.createElement("div");
  footer.className = "pac-boot-error-actions";
  footer.append(close, copyDetails);
  details.append(title, privacy, report, footer, status);

  const showDetails = document.createElement("button");
  showDetails.type = "button";
  showDetails.textContent = copy.showDetails;
  showDetails.setAttribute("aria-haspopup", "dialog");
  showDetails.addEventListener("click", () => details.showModal());
  actions.className = "pac-boot-error-actions";
  actions.append(showDetails);
  updateNote.setAttribute("role", "status");
  content.append(message, actions, updateNote, details);
  frame.append(anchor, content);
  viewport.append(frame);
  screen.append(artwork, viewport);
  shell.replaceChildren(screen);

  // An unavailable artwork chunk must leave the recovery controls usable.
  void import("./mountRecoveryArtwork")
    .then(({ mountRecoveryArtwork }) => mountRecoveryArtwork(artwork, anchor))
    .catch(() => {});
}
