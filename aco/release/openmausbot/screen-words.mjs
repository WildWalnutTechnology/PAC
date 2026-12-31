// The published server has already compiled the language tables. Extend those
// tables before their matchers are created, exactly as in the exported source.
import * as NodeFS from "node:fs";

const words = JSON.parse(
  NodeFS.readFileSync(
    new URL("../../../shared/pac-contracts/src/botScreenWords.sv.json", import.meta.url),
    "utf8",
  ),
);
const entry = process.argv[2];
let source = NodeFS.readFileSync(entry, "utf8");
for (const table of ["FINAL_ACTIONS", "SECRET_FIELDS"]) {
  const hook = table + "={en:{words:[";
  if (source.split(hook).length !== 2 || !words[table]?.length) {
    throw new Error("Review OpenMausBot saved-step language table " + table);
  }
  source = source.replace(
    hook,
    () => table + "={sv:{words:" + JSON.stringify(words[table]) + "},en:{words:[",
  );
}
NodeFS.writeFileSync(entry, source);
