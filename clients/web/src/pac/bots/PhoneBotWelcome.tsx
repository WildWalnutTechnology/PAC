import { BotAvatar } from "@pac/mascot";

/** The real title is already in the header. Empty conversations need no sample tasks. */
export function PhoneBotWelcome(props: { id: string; avatar: string; name: string }) {
  return (
    <div
      data-pac-phone-bot-welcome=""
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-15 bottom-0 z-2 grid place-items-center bg-(--pac-touch-canvas) pb-32"
    >
      <BotAvatar
        bot={{ botId: props.id, name: props.name, avatar: props.avatar }}
        skin={false}
        size={88}
        idleTricks={false}
      />
    </div>
  );
}
