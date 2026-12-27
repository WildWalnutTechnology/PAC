import { msg, plural, part, T, useGT, useMessages, type M, Var, useLocale } from "gt-react";
import { ChevronDown, CircleAlert, X } from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";
import { observeResize } from "~/lib/observeResize";
import {
  getSlowRpcAckRequestsValue,
  subscribeSlowRpcAckRequests,
  type SlowRpcAckRequest,
} from "./requestLatencyState";
import "./slowRequestBanner.css";

function describeSlowRequests(m: M, requests: ReadonlyArray<SlowRpcAckRequest>): string {
  const count = requests.length;
  const thresholdSeconds = Math.round(
    Math.min(...requests.map((request) => request.thresholdMs)) / 1000,
  );

  return m(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} request`,
        other: part`${{ count }} requests`,
      },
    )} waiting longer than ${{ thresholdSeconds }}s.`,
  );
}

export function SlowRequestBanner() {
  const requests = useSyncExternalStore(subscribeSlowRpcAckRequests, getSlowRpcAckRequestsValue);
  return requests.length ? <PendingRequests requests={requests} /> : null;
}

// The phone cannot spare a permanent overlay above its back button or first row.
// Measure the actual translated content, including expanded details and larger text.
function reservePhoneSpace(banner: HTMLElement | null) {
  if (!banner) return;
  const { style } = banner.ownerDocument.documentElement;
  const sync = () => {
    style.setProperty("--pac-slow-height", `${Math.ceil(banner.getBoundingClientRect().height)}px`);
  };
  sync();
  const stop = observeResize(banner, sync);
  return () => {
    stop();
    style.removeProperty("--pac-slow-height");
  };
}

function PendingRequests({ requests }: { requests: readonly SlowRpcAckRequest[] }) {
  const m = useMessages();
  const gt = useGT();
  const locale = useLocale();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <section
      ref={reservePhoneSpace}
      data-pac-slow-banner=""
      aria-label={gt`Some requests are slow`}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          setDismissed(true);
        }
      }}
    >
      <div data-banner-row="">
        <CircleAlert size={16} aria-hidden="true" />
        <span role="status">{describeSlowRequests(m, requests)}</span>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? gt`Hide requests` : gt`Show requests`}
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        <button type="button" aria-label={gt`Close`} onClick={() => setDismissed(true)}>
          <X size={14} />
        </button>
      </div>
      <ul id={id} hidden={!expanded}>
        {requests.map((request) => {
          const split = request.tag.indexOf(" · ");
          return (
            <li key={request.requestId}>
              <code>{split < 0 ? request.tag : request.tag.slice(0, split)}</code>
              {split >= 0 && <span>{request.tag.slice(split + 3)}</span>}
              <small>
                <T>
                  Started <Var>{new Date(request.startedAt).toLocaleTimeString(locale)}</Var>
                </T>
              </small>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
