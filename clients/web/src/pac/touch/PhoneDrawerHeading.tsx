import { T, useGT } from "gt-react";

export function PhoneDrawerHeading({ group }: { group: "pinned" | "recent" | "other" }) {
  const gt = useGT();
  return (
    <h2 data-phone-drawer-heading="">
      {group === "pinned" ? (
        gt({ context: "PAC phone chat list" })`Pinned`
      ) : group === "recent" ? (
        <T>Recently used</T>
      ) : (
        gt`Other`
      )}
    </h2>
  );
}
