import {
  FILES,
  SPACE,
  isProjectLayoutSnapshot,
  type ProjectLayout,
  type ProjectLayoutSnapshot,
  type UploadState,
} from "@t3tools/pac-contracts";
import { isPacApiError, PacApiError, type PacApi } from "../api";
import { hashBlob } from "../files/uploadRunner";
import { sameLayout } from "./projectLayout.logic";

type LayoutApi = Pick<PacApi, "get" | "post" | "request">;
const limit = 2 * 1024 * 1024;

function conflict(): never {
  throw new PacApiError({
    kind: "http",
    status: 409,
    code: "conflict",
    message: "Project groups changed.",
  });
}

// Only an explicit missing route permits the old, authenticated Files transport.
// A rejected identity, a proxy error or an unreadable layout must never look empty.
export async function openProjectLayout(
  api: LayoutApi,
  account: string,
  signal: AbortSignal,
  active: () => boolean,
) {
  try {
    const snapshot = await api.get<ProjectLayoutSnapshot>(SPACE.layout, { signal });
    return {
      snapshot,
      storage: "account",
      save: (next: ProjectLayout) =>
        api.post<ProjectLayoutSnapshot>(
          SPACE.layout,
          { ...next, revision: snapshot.revision },
          { signal },
        ),
    };
  } catch (error) {
    if (
      !isPacApiError(error) ||
      error.status !== 404 ||
      error.code !== "not_found" ||
      error.originalMessage !== "No PAC route " + SPACE.layout + "."
    )
      throw error;
  }

  // The owned computer already scopes its home. Keep different PAC sign-ins
  // separate too, without putting an email address in a filename or the JSON.
  const owner = await hashBlob(new Blob([account]), signal);
  const path = ".config/pac/project-groups/v1-" + owner + ".json";
  const check = () => {
    signal.throwIfAborted();
    if (!active()) throw new DOMException("Account or computer changed", "AbortError");
  };
  async function read(): Promise<ProjectLayoutSnapshot> {
    check();
    try {
      const data = await api.get<unknown>(FILES.content, {
        query: { path },
        signal,
        headers: { Range: "bytes=0-" + limit },
      });
      if (!isProjectLayoutSnapshot(data) || data.revision === 0)
        throw new PacApiError({ kind: "invalid-response", message: "Invalid project groups." });
      return data;
    } catch (error) {
      if (
        isPacApiError(error) &&
        error.status === 404 &&
        error.code === "not_found" &&
        error.originalMessage === "No such file: " + path
      )
        return { revision: 0, groups: [], order: [] };
      throw error;
    }
  }
  const snapshot = await read();
  async function save(layout: ProjectLayout) {
    const next = { ...layout, revision: snapshot.revision + 1 };
    const body = new Blob([JSON.stringify(next)], { type: "application/json" });
    if (!isProjectLayoutSnapshot(next) || body.size > limit)
      throw new PacApiError({ kind: "invalid-response", message: "Invalid project groups." });
    const sha256 = await hashBlob(body, signal);
    check();
    const upload = await api.post<UploadState>(
      FILES.uploads,
      { path, size: body.size, sha256 },
      { signal },
    );
    check();
    const response = await api.request("PUT", FILES.uploadChunk(upload.uploadId), {
      query: { offset: 0 },
      body,
      signal,
    });
    await response.json();
    // Stage first, then check for a competing writer immediately before replacing.
    if (snapshot.revision && !sameLayout(await read(), snapshot)) conflict();
    check();
    await api.post(
      FILES.uploadCommit(upload.uploadId),
      { onConflict: snapshot.revision ? "replace" : "fail" },
      { signal },
    );
    if (!sameLayout(await read(), next)) conflict();
    return next;
  }
  return { snapshot, storage: "file", save };
}
