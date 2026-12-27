import { useGT } from "gt-react";
import { Segmented } from "./ui";

export function UsageBarPicker(props: {
  readonly showUsed: boolean;
  readonly onChange: (showUsed: boolean) => void;
}) {
  const gt = useGT();
  return (
    <Segmented
      label={gt`Usage bar`}
      value={props.showUsed ? "used" : "remaining"}
      options={[
        { value: "remaining", label: gt`Remaining` },
        { value: "used", label: gt`Used` },
      ]}
      onChange={(value) => props.onChange(value === "used")}
    />
  );
}
