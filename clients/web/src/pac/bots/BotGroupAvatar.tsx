import { useGT } from "gt-react";
import { BotAvatar, withPortraitHair } from "@pac/mascot";
import { useId, useState } from "react";
import { usePacAccount } from "../shell/accountBridge";
import type { BotRosterItem } from "./botRoster";

// Paint the user and up to three members back to front. The silhouette follows
// the actual portrait, including non-circular shapes and transparent corners.
export function BotGroupAvatar({
  members,
  size,
}: {
  readonly members: NonNullable<BotRosterItem["members"]>;
  readonly size: number;
}) {
  const gt = useGT();
  const account = usePacAccount();
  const [failed, setFailed] = useState<string | null>(null);
  const filterId = "pac-grp-cutout-" + useId().replace(/:/g, "");
  const photo = account?.avatar;
  const count = Math.min(3, members.length);
  const cluster = Math.round(size * (size >= 80 ? 0.68 : size >= 44 ? 0.72 : 0.9));
  const photoSize = Math.max(12, Math.round(cluster * (count === 1 ? 0.62 : 0.56)));
  const head = Math.max(15, Math.round(cluster * (count === 1 ? 0.76 : 0.69)));
  const cutout = { filter: `url(#${filterId})` };
  const portrait = (index: number, position: string) => {
    const member = members[index];
    return member ? (
      <span style={cutout} className={`absolute inline-grid ${position}`}>
        <BotAvatar bot={member} size={head} crop="tight" motion={false} interactive={false} />
      </span>
    ) : null;
  };
  return (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className="relative inline-grid shrink-0 place-items-center select-none"
    >
      <svg width="0" height="0" className="pointer-events-none absolute">
        <defs>
          <filter id={filterId} x="-30%" y="-30%" width="160%" height="160%">
            <feMorphology
              in="SourceAlpha"
              operator="dilate"
              radius={size >= 80 ? 2.8 : size >= 44 ? 2.3 : 1.5}
              result="dilated"
            />
            <feFlood floodColor="var(--pac-roster-bg, var(--sidebar))" result="bg" />
            <feComposite in="bg" in2="dilated" operator="in" result="outline" />
            <feMerge>
              <feMergeNode in="outline" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
      </svg>
      <span style={{ width: cluster, height: cluster }} className="relative block">
        {count > 1 && portrait(0, "-top-[4%] -right-[5%]")}
        {photo && photo !== failed ? (
          <span className="absolute top-[2%] left-[2%] inline-grid" style={cutout}>
            <img
              src={photo}
              alt=""
              draggable={false}
              referrerPolicy="no-referrer"
              onError={() => setFailed(photo)}
              className="rounded-full bg-card object-cover"
              style={{ width: photoSize, height: photoSize }}
            />
          </span>
        ) : (
          <span className="absolute -top-[4%] -left-[4%] inline-grid" style={cutout}>
            <BotAvatar
              bot={{
                botId: account?.id ? `me:${account.id}` : "pac-me-owner",
                name: account?.name ?? gt`Me`,
                avatar: withPortraitHair("portrait:assistant:0", "#2b2b2b"),
              }}
              size={head}
              crop="tight"
              motion={false}
              interactive={false}
            />
          </span>
        )}
        {count === 1 && portrait(0, "-right-[4%] -bottom-[4%]")}
        {count === 3 && portrait(2, "-right-[5%] -bottom-[5%]")}
        {count > 1 &&
          portrait(1, count === 2 ? "-bottom-[5%] left-[14%]" : "-bottom-[5%] -left-[4%]")}
      </span>
    </span>
  );
}
