import { $, esc, icon } from "./common.js";
import { gptDimensions, nativePresets, pixelError } from "./nativeSize.js";
export function nativeDimensions(d, m) {
  const gpt = !!m.qualities;
  const value = gpt ? gptDimensions(d) : d.size;
  const [w, h] = /^\d+x\d+$/.test(value) ? value.split("x").map(Number) : [];
  const input = (key, n, label) =>
    "<label>" +
    key.toUpperCase() +
    '<input type="number" aria-label="原生' +
    label +
    '" min="16" max="' +
    (gpt ? 3840 : 14142) +
    '" step="16" placeholder="自动" data-native-pixel="' +
    key +
    '" value="' +
    (n || "") +
    '"></label>';
  const widthRow =
    '<h3>原生尺寸 <span title="宽高须为 16 的倍数。调整此处会改变模型原图和报价。">' +
    icon("Info", 13) +
    '</span></h3><div class="generation-size native-size">' +
    input("w", w, "宽度") +
    '<button data-pixel-lock aria-label="锁定原图宽高比" title="锁定原图宽高比" aria-pressed="false">' +
    icon("Link2Off", 14) +
    "</button>" +
    input("h", h, "高度") +
    '</div><small class="pixel-error" role="status"></small>';
  if (!gpt) return widthRow;
  const buttons = nativePresets.map(([label, size]) => {
    const [a, b] = size.split("x").map(Number);
    const shape =
      a && b
        ? '<i style="width:' +
          (16 * a) / Math.max(a, b) +
          "px;height:" +
          (16 * b) / Math.max(a, b) +
          'px"></i>'
        : icon("Scan", 16);
    return (
      '<button data-native="size" data-value="' +
      esc(size) +
      '" title="' +
      esc(size === "auto" ? label : size.replace("x", " × ")) +
      '" aria-pressed="' +
      (value === size) +
      '">' +
      shape +
      esc(label) +
      "</button>"
    );
  });
  return (
    widthRow + '<h3>宽高比</h3><div class="generation-choices native-presets">' + buttons.join("") + "</div>"
  );
}
export function updatePixels(popup, e, d, model) {
  const w = $('[data-native-pixel="w"]', popup),
    h = $('[data-native-pixel="h"]', popup);
  const lock = $("[data-pixel-lock]", popup);
  const horizontal = e.target === w;
  if (lock.ariaPressed === "true" && e.target.valueAsNumber > 0) {
    const ratio = Number(lock.dataset.lockedRatio);
    (horizontal ? h : w).value =
      16 * Math.max(1, Math.round((e.target.valueAsNumber * (horizontal ? 1 / ratio : ratio)) / 16));
  }
  const error = pixelError(w.valueAsNumber, h.valueAsNumber, !!model.qualities);
  $(".pixel-error", popup).textContent = error;
  w.setAttribute("aria-invalid", String(!!error));
  h.setAttribute("aria-invalid", String(!!error));
  const size = w.value + "x" + h.value;
  for (const option of popup.querySelectorAll(".native-presets button"))
    option.setAttribute("aria-pressed", String(!error && option.dataset.value === size));
  if (!error) {
    d.size = size;
    d.ratio = "";
    const pick = $('select[data-native="size"]', popup);
    if (pick) {
      const custom = pick.querySelector("option[data-custom]") || document.createElement("option");
      custom.value = size;
      custom.dataset.custom = "";
      custom.textContent = "自定义";
      if (!custom.parentNode) pick.append(custom);
      pick.value = size;
    }
  }
  return !error;
}
export function lockPixels(popup, b) {
  const enabled = b.ariaPressed !== "true";
  const w = $('[data-native-pixel="w"]', popup).valueAsNumber;
  const h = $('[data-native-pixel="h"]', popup).valueAsNumber;
  b.dataset.lockedRatio = String(w && h ? w / h : 1);
  b.ariaPressed = String(enabled);
  b.innerHTML = icon(enabled ? "Link2" : "Link2Off", 14);
}
