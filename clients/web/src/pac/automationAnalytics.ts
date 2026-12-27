import { measureCommand } from "./commandAnalytics";

const operations = {
  create: "automation_create",
  edit: "automation_edit",
  toggle: "automation_toggle",
  run: "automation_run_request",
  delete: "automation_delete",
} as const;

// A manual run is acknowledged before execution. Never count the scheduler's background work.
export function measureAutomation(environmentId: string, action: keyof typeof operations) {
  return measureCommand(environmentId, operations[action]);
}
