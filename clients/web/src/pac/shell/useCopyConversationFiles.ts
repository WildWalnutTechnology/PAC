import { useGT } from "gt-react";
import {
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  type ChatAttachment,
  type EnvironmentId,
} from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { resolveAssetUrl } from "../../assets/assetUrls";
import { assetEnvironment } from "../../state/assets";
import { attachmentEnvironment } from "../../state/attachments";
import { readPreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";

export function useCopyConversationFiles() {
  const gt = useGT();
  const readUrl = useAtomQueryRunner(assetEnvironment.createUrl, { reportFailure: false });
  const mint = useAtomCommand(attachmentEnvironment.createUploadUrl);
  return async (
    attachment: ChatAttachment,
    from: EnvironmentId,
    to: EnvironmentId,
  ): Promise<ChatAttachment> => {
    const source = readPreparedConnection(from);
    const destination = readPreparedConnection(to);
    if (!source || !destination)
      throw new Error(gt`Connect both computers before moving this conversation.`);
    const signed = await readUrl({
      environmentId: from,
      input: { resource: { _tag: "attachment", attachmentId: attachment.id } },
    });
    if (signed._tag !== "Success") throw squashAtomCommandFailure(signed);
    const url = resolveAssetUrl(source.httpBaseUrl, signed.value.relativeUrl);
    if (!url) throw new Error(gt`Could not read the original attachment.`);
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok)
      throw new Error(gt`Could not read the attachment “${{ name: attachment.name }}”.`);
    const blob = await response.blob();
    if (blob.size !== attachment.sizeBytes)
      throw new Error(
        gt`The size of the attachment “${{ name: attachment.name }}” does not match.`,
      );
    const imageType = PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find(
      (mime) => mime === attachment.mimeType.toLowerCase(),
    );
    if (attachment.type === "image" && !imageType)
      throw new Error(gt`The destination computer does not support this image format.`);
    const uploaded = await mint({
      environmentId: to,
      input: {
        ...(attachment.type === "image" && imageType
          ? { type: "image" as const, mimeType: imageType }
          : { type: "file" as const, mimeType: attachment.mimeType }),
        name: attachment.name,
        sizeBytes: attachment.sizeBytes,
      },
    });
    if (uploaded._tag !== "Success") throw squashAtomCommandFailure(uploaded);
    const uploadUrl = resolveAssetUrl(destination.httpBaseUrl, uploaded.value.relativeUrl);
    if (!uploadUrl)
      throw new Error(gt`Could not connect to attachment storage on the destination computer.`);
    const sent = await fetch(uploadUrl, {
      method: "POST",
      headers: { "Content-Type": attachment.mimeType },
      body: blob,
      signal: AbortSignal.timeout(300_000),
    });
    if (!sent.ok)
      throw new Error(gt`Could not upload the attachment “${{ name: attachment.name }}”.`);
    return { ...attachment, id: uploaded.value.attachmentId };
  };
}
