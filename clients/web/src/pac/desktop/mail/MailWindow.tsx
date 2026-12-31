import { useGT, useLocale } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useRenderedAppearance } from "~/hooks/useTheme";

import type { PacApi } from "../../api";
import { isPacPhoneDevice } from "../../shell/pacPhone";
import { mountMail, type MailView } from "./mail.mjs";
import css from "./mail.css?inline";


export function MailWindow(props: {
  readonly api: PacApi | null;
  readonly visible: boolean;
  readonly target?: string | undefined;
}) {
  const { api, visible, target } = props;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<MailView | null>(null);
  const phone = isPacPhoneDevice();
  const [detail, setDetail] = useState(false);

  const gt = useGT();
  const locale = useLocale();
  const theme = useRenderedAppearance();
  const initial = useEffectEvent(() => ({ target, visible, theme }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- own one mailbox DOM and transport per connected ACO.
  useEffect(() => {
    if (!host.current || !api) return;
    const state = initial();
    const mounted = mountMail(host.current, {
      target: state.target,
      css: (css),
      onDetail: (undefined),
      locale,
      call: (body, signal) => api.post("/pac/mail", body, { signal }),
    });
    mounted.setActive(state.visible);
    mounted.setTheme(state.theme);
    view.current = mounted;
    return () => {
      mounted.destroy();
      view.current = null;
    };
  }, [api, locale, phone]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handle navigation in place so a dirty draft can ask before being discarded.
  useEffect(() => {
    if (target) void view.current?.open(target);
  }, [target]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the isolated app with the desktop theme and visibility.
  useEffect(() => {
    view.current?.setActive(visible);
    view.current?.setTheme(theme);
  }, [theme, visible]);

  if (!api) {
    return <span className="m-auto text-pac-sm text-muted-foreground">{gt`Waiting for ACO…`}</span>;
  }
  return (
    <div
      ref={host}
      data-pac-native-window="mail"
      data-phone-mail={(undefined)}
      data-phone-own-navigation={(undefined)}
      className="min-h-0 min-w-0 flex-1"
    />
  );
}
