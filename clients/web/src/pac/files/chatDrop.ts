import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { toastManager } from "~/components/ui/toast";
import { pendingDraftWork } from "~/components/chat/pendingDraftWork";
import { useComposerDraftStore, type DraftId } from "~/composerDraftStore";
import { COMPUTER_LINK, PAC_UPLOADS_DIR, type PacDeviceFileImport } from "@t3tools/pac-contracts";
import type { EnvironmentId } from "@t3tools/contracts";
import { pacApiFor } from "../usePacApi";
import { pacLinkPath } from "../workspace/computerLink.logic";
import { uploadFile } from "./uploadRunner";
import { joinPath } from "./files.logic";

/** Use the conversation's computer even if the user changes the active sidebar device. */
export async function uploadChatDrop(environmentId: EnvironmentId, file: File) {
  const api = pacApiFor(environmentId);
  if (!api) throw new Error(m(msg("Not connected")));
  const { entry } = await uploadFile(api, file, joinPath(PAC_UPLOADS_DIR, file.name), {
    askConflict: () => Promise.resolve("keep-both"),
  });
  return "~/" + entry.path;
}

interface ComposerTarget {
  target: ScopedThreadRef | DraftId;
  insert: (text: string) => boolean;
}

/** Puts a path on the conversation's computer into the draft as a file link. */
export function insertCloudPath(input: ComposerTarget, path: string) {
  const link = serializeComposerFileLink(path) + " ";
  if (input.insert(link)) return;
  // Finish against the original draft even after switching conversations.
  const store = useComposerDraftStore.getState();
  const current = store.getComposerDraft(input.target)?.prompt ?? "";
  store.setPrompt(input.target, current + (current && !/\s$/.test(current) ? " " : "") + link);
}

/**
 * A file picked on a linked device: the conversation's computer copies it into its 上传 folder
 * (straight from the device, not through this one) and the draft gets the copy's path.
 */
export async function addDeviceFileToComposer(
  input: ComposerTarget & {
    environmentId: EnvironmentId;
    draftKey: string;
    device: { slug: string; name: string };
    file: { path: string; name: string };
  },
) {
  pendingDraftWork.begin(input.draftKey);
  const toast = toastManager.add({
    type: "loading",
    title: m(msg`Copying ${{ name: input.file.name }} from ${{ device: input.device.name }}`),
    timeout: 0,
  });
  try {
    const api = pacApiFor(input.environmentId);
    if (!api) throw new Error(m(msg("Not connected")));
    const copied = await api.post<PacDeviceFileImport>(
      pacLinkPath(COMPUTER_LINK.importFile, { slug: input.device.slug }),
      { path: input.file.path },
    );
    insertCloudPath(input, "~/" + copied.path);
  } catch (error) {
    toastManager.add({
      type: "error",
      title: m(msg("Upload failed")),
      description:
        error instanceof Error ? input.file.name + " · " + error.message : input.file.name,
    });
  } finally {
    toastManager.close(toast);
    pendingDraftWork.end(input.draftKey);
  }
}

export async function addCloudDropToComposer(input: {
  environmentId: EnvironmentId;
  files: File[];
  draftKey: string;
  target: ScopedThreadRef | DraftId;
  attachImages: (images: File[]) => Promise<unknown>;
  insert: (text: string) => boolean;
}) {
  const images = input.files.filter((file) => file.type.startsWith("image/"));
  const documents = input.files.filter((file) => !file.type.startsWith("image/"));
  pendingDraftWork.begin(input.draftKey);
  const toast = documents.length
    ? toastManager.add({
        type: "loading",
        title: m(msg`Uploading ${{ name: documents.map((file) => file.name).join(", ") }}`),
        timeout: 0,
      })
    : null;
  try {
    // Image attachments reach vision providers and are already collected in the cloud uploads folder.
    if (images.length) await input.attachImages(images);
    for (const file of documents) {
      try {
        insertCloudPath(input, await uploadChatDrop(input.environmentId, file));
      } catch (error) {
        toastManager.add({
          type: "error",
          title: m(msg("Upload failed")),
          description: error instanceof Error ? file.name + " · " + error.message : file.name,
        });
      }
    }
  } finally {
    if (toast !== null) toastManager.close(toast);
    pendingDraftWork.end(input.draftKey);
  }
}
