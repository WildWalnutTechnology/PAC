import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import type { ReactNode } from "react";

import { pacPagePath } from "../pages.logic";
import { InfoCallout, PillButton } from "./ui";

/** Keep recovery actions beside the feature that needs a connection or a newer ACO. */
export function ComputerRequirement(props: {
  readonly target: "connection" | "updates";
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const updates = props.target === "updates";
  return (
    <InfoCallout
      action={
        <PillButton
          onClick={() =>
            void navigate({
              to: pacPagePath("settings", updates ? "updates" : "network"),
            })
          }
        >
          {updates ? <T>Software update</T> : <T>Connection status</T>}
        </PillButton>
      }
    >
      {props.children}
    </InfoCallout>
  );
}
