import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { usePacComputer } from "../usePacApi";

const pathsSchema = Schema.Array(Schema.String);

export function useFavoriteFolders() {
  const { computer } = usePacComputer();
  const [paths, setPaths] = useLocalStorage(
    "pac:favorite-folders:v1:" + (computer?.environmentId ?? ""),
    [],
    pathsSchema,
  );
  function toggle(path: string) {
    if (!computer) return;
    setPaths((current) =>
      current.includes(path) ? current.filter((item) => item !== path) : [...current, path],
    );
  }
  return { paths, toggle };
}
