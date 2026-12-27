import { useGT } from "gt-react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { PacLoader } from "../cache/PacLoading";
import { ConnectionSignal } from "../onboarding/ConnectionSignal";

/** Keep the boot mark only until the viewer knows which device it is contacting. */
export function RemoteScreenLoading(props: {
  readonly status?: ReactNode;
  readonly targetOs?: string | null;
}) {
  const gt = useGT();
  if (props.targetOs !== undefined) {
    return (
      <div
        data-pac-device-connection=""
        className="flex size-full min-h-0 flex-col items-center overflow-y-auto bg-pac-base px-3 py-4 text-pac-fg scrollbar-gutter-both"
      >
        <div className="my-auto w-full max-w-[min(390px,90dvh)]">
          <ConnectionSignal targetOs={props.targetOs} />
          <div
            role="status"
            className="mt-6 grid justify-items-center gap-2 text-center text-sm wrap-anywhere [&>span:first-child]:text-xl [&>span:first-child]:font-semibold"
          >
            {props.status}
          </div>
        </div>
      </div>
    );
  }
  const shell = document.querySelector(
    '#boot-shell[data-pac-boot-overlay="remote"] #boot-shell-card',
  );
  const label = props.status ?? gt`Checking access…`;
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
          size="lg"
          label={<span className="grid justify-items-center gap-2 px-4 text-center">{label}</span>}
        />
      )}
    </div>
  );
}
