import type { RefObject } from "react";
import GrainMass from "./GrainMass";

export default function RecoveryArtwork(props: {
  readonly appearance: "light" | "dark";
  readonly background: string;
  readonly anchorRef: RefObject<HTMLElement | null>;
}) {
  return <GrainMass density={3} scale={145} {...props} />;
}
