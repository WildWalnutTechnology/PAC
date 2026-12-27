import type { AssetResource, EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import type { AssetUrlState } from "~/assets/assetUrls";
import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import { isPacProduct } from "../product";
import { claimChatImage, cachedBlobUrl } from "./chatImageUrls";
import { observeIntersection } from "~/lib/observeIntersection";
import { chatImages } from "./chatImages";

/** Start a cold read shortly before its virtualized row reaches the conversation viewport. */
export function useChatImageProximity() {
  const [near, setNear] = useState(false);
  const observe = (element: HTMLElement | null) => {
    if (!element || near) return;
    const root = element.closest(".messages-timeline-scroll, [data-assistant-citation-viewport]");
    if (!root || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    return observeIntersection(
      element,
      (entry) => {
        if (entry.isIntersecting) setNear(true);
      },
      { root, rootMargin: "480px 0px" },
    );
  };
  return { near, observe };
}

/** Return undefined for the native image path, null while looking up local bytes. */
export function useChatImage(
  environmentId: EnvironmentId,
  resource: AssetResource,
  asset: AssetUrlState,
  enabled: boolean,
  mutationId: string | null,
  near = true,
) {
  const account = usePacSnapshot()?.account;
  const owner = pacBridge()
    ? account?.status === "signed-in"
      ? account.user?.email
      : null
    : "web";
  const file = resource._tag === "workspace-file" || resource._tag === "media-file";
  const immutable = resource._tag === "attachment" || resource._tag === "tool-output-image";
  const mutation = immutable ? null : mutationId;
  const url = asset._tag === "Success" ? asset.url : null;
  const version =
    asset._tag !== "Success"
      ? null
      : immutable
        ? "immutable"
        : (asset.fileRevision ?? mutation ?? String(asset.expiresAt));
  const allowed =
    asset._tag === "Success" || (file && asset._tag === "Loading" && asset.mayReadCachedFile);
  const key =
    enabled &&
    isPacProduct() &&
    owner &&
    (file || immutable) &&
    allowed &&
    (!url || /^(?:https?:\/\/|t3code(?:-dev)?:\/\/app\/api\/assets\/)/i.test(url))
      ? JSON.stringify([
          owner,
          environmentId,
          JSON.stringify(resource, Object.keys(resource).sort()),
        ])
      : null;
  const [result, setResult] = useState<{
    key: string;
    version: string | null;
    url: string | null;
    src: string | undefined;
    dimensions: { width: number; height: number } | undefined;
  } | null>(null);

  const hot = key ? chatImages.peek(key) : undefined;
  const match =
    hot && (version === null ? hot.mutation === mutation : hot.version === version)
      ? hot
      : undefined;
  const load = near || !!match;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read local bytes and hold the displayed URL while this image is mounted
  useEffect(() => {
    if (!key || !load) return;
    let active = true;
    let lease: ReturnType<typeof claimChatImage> | undefined;
    void chatImages
      .load(key, version, mutation, url)
      .catch(() => undefined)
      .then((entry) => {
        if (!active) return;
        lease = entry?.blob ? claimChatImage(entry.blob) : undefined;
        setResult({
          key,
          version,
          url,
          src: lease?.src ?? entry?.src,
          dimensions: entry?.dimensions,
        });
      });
    return () => {
      active = false;
      lease?.release();
    };
  }, [key, version, mutation, url, load]);

  if (!key) return undefined;
  const hotUrl = match?.blob ? cachedBlobUrl(match.blob) : match?.src;
  if (hotUrl) return { src: hotUrl, dimensions: match?.dimensions };
  if (result?.key === key && result.version === version && result.url === url)
    return result.src ? { src: result.src, dimensions: result.dimensions } : undefined;
  return null;
}
