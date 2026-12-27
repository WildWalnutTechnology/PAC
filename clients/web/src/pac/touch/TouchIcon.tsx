import { useId } from "react";
import { DesktopGlyph } from "../desktop/glyphs";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { isPacPhoneDevice } from "../shell/pacPhone";
import phoneChats from "./phone-chats.webp";
import phoneBots from "./phone-bots.svg";

export type DockSection = "chats" | "assistants" | "work" | "files";

// The dock artwork has its own palette in both appearances.
const art = {
  ink: "#FFFFFF",
  chatShade: "#1367DE",
  command: "#1486F9",
  botGold: "#FFECA0",
  botCyan: "#A6F8FF",
  workLeft: "#9DA2B3",
  workRight: "#E3E6ED",
} as const;

const inks = {
  chats: ["#42cbff", "#0065fc"],
  assistants: ["#cc84ff", "#5632e8"],
  work: ["#484951", "#090a0c"],
  space: ["#aea6ff", "#464bd1"],
} as const;

const phoneArtwork: Partial<Record<DockSection | "space", string>> = {
  chats: phoneChats,
  assistants: phoneBots,
};

export function TouchIcon({ name, size = 64 }: { name: DockSection | "space"; size?: number }) {
  const id = useId();
  const artwork = phoneArtwork[name];
  if (artwork && isPacPhoneDevice()) {
    return (
      <img
        alt=""
        src={artwork}
        width={size}
        height={size}
        draggable={false}
        className="shrink-0"
        style={{ borderRadius: "23.4%" }}
        data-pac-touch-icon={name}
      />
    );
  }
  if (name === "files") {
    return <DesktopGlyph appId={PAC_APP_IDS.files} kind="files" variant="dock" size={size} />;
  }
  const [start, end] = inks[name];
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className="shrink-0"
      data-pac-touch-icon={name}
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={start} />
          <stop offset="1" stopColor={end} />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14.98" fill={`url(#${id})`} />
      {name === "chats" && (
        <>
          <path
            d="M39 17C53 17 59 25 59 36Q59 45 51 49L52 55L42 52C27 54 17 47 17 35S26 17 39 17Z"
            fill={art.chatShade}
          />
          <path
            d="M30 10C43 10 53 18 53 30S43 50 29 50L23 49Q18 53 10 54L13 44Q6 39 6 30C6 18 17 10 30 10Z"
            fill={art.ink}
          />
          <path
            d="M19 25L25 31L19 37M31 37H40"
            fill="none"
            stroke={art.command}
            strokeWidth="3.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {name === "assistants" && (
        <>
          <path d="M31 6Q34 28 56 31Q34 35 31 57Q28 35 6 31Q28 28 31 6" fill={art.ink} />
          <path d="M48 6Q49 14 57 15Q49 16 48 24Q47 16 39 15Q47 14 48 6" fill={art.botGold} />
          <path d="M50 40Q51 47 58 48Q51 49 50 56Q49 49 42 48Q49 47 50 40" fill={art.botCyan} />
        </>
      )}
      {name === "work" && (
        <>
          <path d="M32 9L53 21L32 33L11 21Z" fill={art.ink} />
          <path d="M11 26L29.5 36.5V56L11 45Z" fill={art.workLeft} />
          <path d="M53 26L34.5 36.5V56L53 45Z" fill={art.workRight} />
        </>
      )}
      {name === "space" && (
        <path
          d="m13 23 19-9 19 9-19 9-19-9Zm0 9 19 9 19-9m-38 9 19 9 19-9"
          stroke={art.ink}
          strokeWidth="3.5"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}
