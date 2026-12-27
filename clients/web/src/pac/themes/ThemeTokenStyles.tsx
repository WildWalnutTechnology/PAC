import { COLOR_VARIABLES, type ThemeTokens } from "./themeTokens";

const CARD = ":is(.rounded-pac-card, .pac-desktop-widget, [data-pac-plan-card], [data-slot=card])";
const POPUP =
  ':is([data-slot$="-popup"], [data-slot="menu-sub-content"], [data-pac-desktop-menu], [data-pac-composer-menu="true"], [data-pac-mention-picker="true"]):not(.h-dvh)';
const CONTROL =
  ":is([data-slot=button], [data-slot=dialog-action], [data-slot=input-control], [data-slot=textarea-control], [data-pac-settings-body] button.rounded-full)";

type Palette = NonNullable<ThemeTokens>["light"];

function rules(root: string, { color, radius, shadow }: Palette): string {
  const variables: string[] = [];
  for (const [name, properties] of Object.entries(COLOR_VARIABLES)) {
    const value = color[name as keyof typeof COLOR_VARIABLES];
    if (!value) continue;
    // The palette engine places its app-theme variables inline. Keep it intact under the overlay.
    for (const property of properties) variables.push(`--${property}:${value}!important;`);
  }
  if (radius.control)
    variables.push(`--radius:${radius.control};--control-radius:${radius.control};`);
  if (radius.card) variables.push(`--radius-pac-card:${radius.card};`);

  const css: string[] = [];
  if (variables.length) {
    // The sidebar has its own palette scope and recomputes contrast from the base colors.
    css.push(`${root},${root} [data-app-sidebar]{${variables.join("")}}`);
  }
  function rule(selector: string, properties: Record<string, string | undefined>) {
    const declarations = Object.entries(properties).flatMap(([key, value]) =>
      value ? [`${key}:${value};`] : [],
    );
    if (declarations.length) css.push(`${root} ${selector}{${declarations.join("")}}`);
  }

  rule(CONTROL, { "border-radius": radius.control });
  rule(CARD, { "border-radius": radius.card, "box-shadow": shadow.card });
  rule(`${CARD}.border:not([data-active])`, { "border-color": color.border });
  rule(POPUP, {
    "background-color": color.popover,
    "border-color": color.border,
    "border-radius": radius.popup,
    "box-shadow": shadow.popup,
  });
  rule("[data-chat-composer-stack]", {
    "--pac-composer-fill": color.card,
    "--pac-composer-corner": radius.card,
  });
  rule(":is([data-pac-desktop],[data-pac-monitor-desktop])", {
    "--pac-desktop-raised": color.card,
    "--pac-desktop-toolbar": color.toolbar,
    "--pac-desktop-edge": color.border,
    "--pac-desktop-divider": color.border,
    "--pac-desktop-hover": color.hover,
    "--pac-desktop-shadow": shadow.card,
    "--pac-desktop-window-shadow": shadow.popup,
  });
  return css.join("\n");
}

/** The document scope includes portals. Unmounting the stylesheet restores the live App palette. */
export function ThemeTokenStyles({ tokens }: { readonly tokens: ThemeTokens }) {
  if (!tokens) return null;
  return (
    <style data-pac-theme-tokens="">
      {rules("html:root:not(.dark)", tokens.light) + rules("html:root.dark", tokens.dark)}
    </style>
  );
}
