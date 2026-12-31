import { useGT } from "gt-react";
import { createPortal } from "react-dom";

import { PacLoader } from "../cache/PacLoading";
import { ConnectionSignal } from "../onboarding/ConnectionSignal";

export function RemoteScreenLoading(props: {
  readonly name?: string | undefined;
  readonly targetOs?: string | null | undefined;
}) {
  const gt = useGT();
  return (
    <div
      data-pac-device-connection=""
      className="flex size-full min-h-0 flex-col items-center overflow-y-auto bg-pac-base px-3 py-4 text-pac-fg scrollbar-gutter-both"
    >
      <div className="my-auto w-full max-w-[min(390px,90dvh)]">
        <ConnectionSignal targetOs={props.targetOs} />
        <div role="status" className="mt-6 text-center text-xl font-semibold wrap-anywhere">
          {props.name ? gt`Connecting to ${{ name: props.name }}…` : gt`Connecting…`}
        </div>
      </div>
    </div>
  );
}

export function RemoteAccessLoading() {
  const gt = useGT();
  const shell = document.querySelector(
    '#boot-shell[data-pac-boot-overlay="remote"] #boot-shell-card',
  );
  const label = gt`Checking access…`;
  return (
    <div
      data-pac-remote-loading=""
      className="grid h-full w-full place-items-center bg-pac-base text-pac-fg"
    >
      {shell ? (
        createPortal(
          <div
            role="status"
            className="absolute top-full mt-4 grid w-max max-w-[90vw] justify-items-center gap-2 text-center text-sm [@media(max-height:380px)]:mt-1 [@media(max-height:380px)]:gap-1"
          >
            {label}
          </div>,
          shell,
        )
      ) : (
        <PacLoader
          page
          size="lg"
          label={<span className="grid justify-items-center gap-2 px-4 text-center">{label}</span>}
        />
      )}
    </div>
  );
}
