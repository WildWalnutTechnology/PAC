import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";

export const ProjectOrder = Schema.Array(Schema.String);
export const ProjectAssignments = Schema.Record(Schema.String, Schema.String);

export function useProjectOrganization(userKey: string) {
  const [legacyOrder, setLegacyOrder] = useLocalStorage(
    `pac:project-order:${userKey}`,
    [],
    ProjectOrder,
  );
  const [workOrder, setWorkOrder] = useLocalStorage(`pac:work-order:${userKey}`, [], ProjectOrder);
  const [projectByThread, setAssignments] = useLocalStorage(
    `pac:thread-projects:${userKey}`,
    {},
    ProjectAssignments,
  );
  return {
    legacyOrder,
    setLegacyOrder,
    workOrder: Array.from(new Set([...workOrder, ...legacyOrder])),
    setWorkOrder,
    projectByThread,
    setAssignments,
  };
}
