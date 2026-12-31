import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, WS_METHODS, type PullRequestListInput } from "@t3tools/contracts";
import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";

const list = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "pac:calendar:authored-prs",
  tag: WS_METHODS.pullRequestsList,
});

// The calendar supplies neither a query nor a target environment. Only send the
// three fields the activity view needs, never account or repository settings.
export async function calendarPullRequests(key: string) {
  const environmentId = EnvironmentId.make(key);
  const rows = new Map<string, { url: string; title: string; createdAt: string }>();
  const signal = AbortSignal.timeout(40_000);
  let cursors: PullRequestListInput["cursors"];
  let partial = false;
  for (let page = 0; page < 5; page++) {
    const input: PullRequestListInput = {
      state: "all",
      involvement: "authored",
      host: "github.com",
      limit: 100,
      ...(cursors ? { cursors } : {}),
    };
    const result = await runAtomCommand(
      appAtomRegistry,
      list,
      { environmentId, input },
      { signal, reportFailure: false },
    );
    if (result._tag === "Failure") throw new Error("PR list unavailable");
    const { entries, viewers, errors, truncated, nextCursors } = result.value;
    if (!page && !viewers["github.com"] && !entries.some((row) => row.viewer)) {
      throw new Error("No connected GitHub account");
    }
    if (errors.length) partial = true;
    for (const row of entries) {
      const viewer = row.viewer ?? viewers[row.host];
      if (
        row.host !== "github.com" ||
        !viewer ||
        row.author?.login.toLowerCase() !== viewer.toLowerCase() ||
        !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/i.test(row.url)
      ) continue;
      const { url, title, createdAt } = row;
      if (rows.size >= 500) {
        partial = true;
        break;
      }
      rows.set(url.toLowerCase(), { url, title, createdAt });
    }
    if (!Object.keys(nextCursors).length) {
      partial ||= truncated;
      break;
    }
    if (page === 4 || rows.size >= 500) {
      partial = true;
      break;
    }
    cursors = nextCursors;
  }
  return { rows: [...rows.values()], partial };
}
