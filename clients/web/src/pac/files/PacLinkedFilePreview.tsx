import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { AttachmentFilePreview } from "~/components/files/AttachmentFilePreview";
import { FileSurfaceFailure, FileSurfaceLoading } from "~/components/files/fileSurfaceChrome";
import type { DraftId } from "~/composerDraftStore";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { requestLinkedFile } from "./linkedFile";
import { isPacApiError } from "../api";
import { usePacApiFor } from "../usePacApi";
import type { LinkedFileSource } from "../workspace/computerLink.logic";
import { FileQuoteAction } from "./FileQuoteAction";

type ReadResult =
  | { kind: "file"; file: Blob }
  | { kind: "large" | "folder" }
  | { kind: "failure"; cause: unknown };

async function readPreview(
  response: Response,
  path: string,
  loadAnyway: boolean,
): Promise<ReadResult> {
  if (!response.ok) return { kind: "failure", cause: response.status };
  // The Files service sends directories as a tar stream. Never unpack or download one for preview.
  if (
    response.headers.get("content-type") === "application/x-tar" &&
    !response.headers.has("content-length")
  ) {
    await response.body?.cancel();
    return { kind: "folder" };
  }
  if (!loadAnyway && Number(response.headers.get("content-length")) > 30 * 1024 * 1024) {
    await response.body?.cancel();
    return { kind: "large" };
  }
  const blob = await response.blob();
  const mime = hostPreviewMimeTypeFromExtension(path.slice(path.lastIndexOf(".")));
  return { kind: "file", file: blob.slice(0, blob.size, mime ?? "application/octet-stream") };
}

export function PacLinkedFilePreview(props: {
  source: LinkedFileSource;
  versionId?: string | undefined;
  environmentId: EnvironmentId;
  target?: ScopedThreadRef | DraftId;
  actionsTarget?: HTMLElement | null | undefined;
  renderUrl?: (url: string, retry: () => void) => ReactNode;
}) {
  const gt = useGT();
  const access = useFilesystemReadAccess(props.environmentId);
  const api = usePacApiFor(props.environmentId);
  const { device, path } = props.source;
  const versionId = device ? undefined : props.versionId;
  const scratchpad = props.source.scratchpadCwd;
  const authorize = useAssetUrlRefresh(
    props.environmentId,
    scratchpad
      ? { _tag: "draft-workspace-file", cwd: scratchpad, path, disposition: "attachment" }
      : null,
  );
  const readScratchpad = useEffectEvent(async (signal: AbortSignal) => {
    const url = await authorize();
    signal.throwIfAborted();
    if (!url) throw new Error(gt`Reconnect to the environment and try again.`);
    return fetch(url, { signal });
  });
  const [result, setResult] = useState<ReadResult | null>(null);
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [request, setRequest] = useState({ loadAnyway: false });
  const retry = (loadAnyway: boolean) => {
    setResult(null);
    setRequest({ loadAnyway });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop the authenticated transfer on tab switch, disconnect or lost access
  useEffect(() => {
    if (!access.canReadFiles) return;
    const controller = new AbortController();
    const { signal } = controller;
    const response = scratchpad
      ? readScratchpad(signal)
      : api && requestLinkedFile(api, { device, path }, signal, versionId);
    if (!response) return;
    void response
      .then((file) => readPreview(file, path, request.loadAnyway))
      .then(
        (value) => {
          if (!signal.aborted) setResult(value);
        },
        (cause: unknown) => {
          if (!signal.aborted) setResult({ kind: "failure", cause });
        },
      );
    return () => controller.abort();
  }, [api, access.canReadFiles, device, scratchpad, path, request, versionId]);

  if (access.isPending) return <FileSurfaceLoading />;
  if (!access.canReadFiles) {
    return (
      <FileSurfaceFailure message={access.error ?? gt`This connection cannot read host files.`} />
    );
  }
  if (!api && !scratchpad)
    return <FileSurfaceFailure message={gt`Reconnect to the environment and try again.`} />;
  if (!result) return <FileSurfaceLoading />;
  if (result.kind === "large") {
    return (
      <FileSurfaceFailure
        message={gt`This file is too large to preview.`}
        onLoadAnyway={() => retry(true)}
      />
    );
  }
  if (result.kind === "file") {
    const file = result.file;
    if (props.renderUrl)
      return (
        <LinkedBlob
          file={file}
          renderUrl={props.renderUrl}
          retry={() => retry(request.loadAnyway)}
        />
      );
    return (
      <div ref={setSurface} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {props.target && (
          <FileQuoteAction
            surface={surface}
            path={path}
            target={props.target}
            environmentId={props.environmentId}
          />
        )}
        <AttachmentFilePreview
          name={path.split("/").at(-1) || path}
          file={file}
          actionsTarget={props.actionsTarget}
          mimeType={file.type}
          sizeBytes={file.size}
          origin={device?.name ?? gt`Cloud computer`}
        />
      </div>
    );
  }

  const error = result.kind === "failure" && isPacApiError(result.cause) ? result.cause : null;
  const message = () => {
    if (result.kind === "folder" || error?.code === "not_a_file") {
      return gt`The path is a directory or special file, not a regular file.`;
    }
    if (error?.code === "not_found") return gt`'${{ path }}' does not exist.`;
    if (error?.code === "device_unreachable" || error?.code === "device_not_found") {
      return device?.online === false
        ? gt`This device is offline`
        : gt`Could not connect to this device`;
    }
    if (error?.status === 401) return gt`Reconnect to the environment and try again.`;
    if (error?.status === 403)
      return gt`This device does not have permission to access ${{ host: path }}`;
    if (error?.kind === "network") return gt`The computer did not answer.`;
    return gt`This file could not be loaded.`;
  };
  return <FileSurfaceFailure message={message()} onRetry={() => retry(request.loadAnyway)} />;
}

function LinkedBlob(props: {
  file: Blob;
  renderUrl: (url: string, retry: () => void) => ReactNode;
  retry: () => void;
}) {
  const [source, setSource] = useState<{ file: Blob; url: string } | null>(null);
  const file = props.file;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the full-text viewer and its worker share a temporary URL for the device bytes
  useEffect(() => {
    const url = URL.createObjectURL(file);
    // oxlint-disable-next-line react/set-state-in-effect -- expose the URL only for the lifetime of this Blob
    setSource({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return source?.file === file ? props.renderUrl(source.url, props.retry) : <FileSurfaceLoading />;
}
