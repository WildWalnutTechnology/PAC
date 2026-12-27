import { useGT } from "gt-react";
import { PacPageMessage } from "../PacPageFrame";
import { PhoneLibraryBar } from "./TouchStatus";

export function PhoneBots() {
  const gt = useGT();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PhoneLibraryBar section="assistants" />
      <PacPageMessage title="OpenMausBot" detail={gt`Not installed`} />
    </div>
  );
}
