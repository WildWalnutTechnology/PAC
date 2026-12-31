import { useGT, useLocale } from "gt-react";
import { useOpeningBotGrant } from "./useOpeningBotGrant";
import { useEffect, useLayoutEffect, useState } from "react";

import { useTheme } from "~/hooks/useTheme";
import { readPreparedConnection } from "~/state/session";

import { refreshOpeningSession } from "../connection/initialSshSession";
import { useIs3DTheme } from "../themes/themeStore";
import { preloadPacPage } from "../pages";
import { pacApiFor, usePacApiFor, usePacComputer } from "../usePacApi";
import {
  botFrameKey,
  openBotFrame,
  postToBotFrame,
  setBotFramePlace,
  useBotFrame,
} from "./botFrame";
import { awaitBotConnection } from "./botSession";

/** Start the offscreen conversation as soon as the computer is connected. */
export function BotFrameWarmup({
  phone = false,
  enabled = true,
}: {
  phone?: boolean;
  enabled?: boolean;
}) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const environmentId = computer?.environmentId ?? null;
  const openingApi = useOpeningBotGrant(environmentId);
  const api = usePacApiFor(environmentId) ?? openingApi;
  const locale = useLocale();
  const { resolvedTheme } = useTheme();
  const [theme] = useState(resolvedTheme);
  const avatarStyle = useIs3DTheme() ? "3d" : "card";
  const loaded = useBotFrame()?.loaded;
  const title = gt`BOTS`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the Bot app's frame, a DOM node outside React, ahead of the BOTS view
  useLayoutEffect(() => {
    const place = api?.connection?.baseUrl ?? null;
    setBotFramePlace(place ? api : null, environmentId);
    if (!enabled) return;
    // The local composer can load while the connection is still being prepared.
    if (environmentId) void preloadPacPage("bots");
    if (!api || !place) return environmentId ? awaitBotConnection(environmentId) : undefined;
    // Join the activity stream's in-flight request. Waiting for idle can miss
    // it entirely on a busy startup and require a second trip to the computer.
    openBotFrame({
      api,
      warmup: true,
      onSessionOpened: () => {
        if (!phone && environmentId && pacApiFor(environmentId) === api) {
          refreshOpeningSession(readPreparedConnection(environmentId));
        }
      },
      key: botFrameKey({ place, locale, roster: !phone }),
      botId: undefined,
      theme,
      avatarStyle,
      locale,
      roster: !phone,
      title,
    });
  }, [api, environmentId, locale, theme, avatarStyle, title, phone, enabled]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the parked Bot document in sync while Settings is open.
  useEffect(() => {
    if (loaded) postToBotFrame({ type: "theme", value: resolvedTheme, avatarStyle });
  }, [loaded, resolvedTheme, avatarStyle]);
  return null;
}
