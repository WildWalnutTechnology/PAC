import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { T, useGT } from "gt-react";
import { CheckIcon, CopyIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";

import { isPacApiError, type PacApi } from "../api";

interface ExternalMcpTokenResponse {
  readonly token: string;
  readonly sessionId: string;
  readonly expiresAt: number;
  readonly mcpUrl: string;
  readonly capabilities: readonly string[];
  readonly commands: {
    readonly claude: string;
    readonly codex: string;
  };
}

/**
 * Issues a least-privilege `pac-desktop` scoped MCP token so external terminal Agents
 * (Claude Code / Codex CLI / Cursor) can drive PAC Spaces and Apps without exposing secrets.
 */
export function ExternalMcpDialog(props: {
  readonly api: PacApi | null;
  readonly open: boolean;
  readonly appTitle?: string | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [data, setData] = useState<ExternalMcpTokenResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"claude" | "codex" | "json">("claude");
  const [copied, setCopied] = useState<string | null>(null);

  const label = props.appTitle ? gt`External CLI (${{ app: props.appTitle }})` : gt`External CLI`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches a fresh scoped token when the dialog opens
  useEffect(() => {
    if (!props.open || !props.api) return;
    let cancelled = false;
    void props.api
      .post<ExternalMcpTokenResponse>("/pac/desktop/external-mcp-token", { label })
      .then((response) => {
        if (cancelled) return;
        setData(response);
        setError(null);
      })
      .catch((cause) => {
        if (cancelled) return;
        setError(isPacApiError(cause) ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, props.api, label]);

  const rotateToken = async () => {
    if (!props.api || loading) return;
    setLoading(true);
    setError(null);
    try {
      const response = await props.api.post<ExternalMcpTokenResponse>(
        "/pac/desktop/external-mcp-token",
        { label },
      );
      setData(response);
    } catch (cause) {
      setError(isPacApiError(cause) ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  };

  const jsonSnippet = data
    ? JSON.stringify(
        {
          mcpServers: {
            "pac-desktop": {
              type: "http",
              url: data.mcpUrl,
              headers: { Authorization: `Bearer ${data.token}` },
            },
          },
        },
        null,
        2,
      )
    : "";

  const activeSnippet = !data
    ? ""
    : tab === "claude"
      ? data.commands.claude
      : tab === "codex"
        ? data.commands.codex
        : jsonSnippet;

  const copy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      toastManager.add({ type: "success", title: gt`Copied to clipboard` });
      window.setTimeout(() => setCopied((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      toastManager.add({ type: "error", title: gt`Copy failed` });
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={(next) => (!next ? props.onClose() : undefined)}>
      <DialogPopup data-pac-task-dialog="" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Connect external CLI</T>
          </DialogTitle>
          <p className="text-xs text-pac-muted">
            <T>Use Claude Code, Codex CLI, or Cursor with your PAC Spaces and Apps.</T>
          </p>
        </DialogHeader>

        <div className="min-h-0 space-y-4 overflow-y-auto px-6 pb-6">
          {error ? (
            <div className="rounded-pac-card border border-pac-bad/55 px-4 py-3 text-xs text-pac-bad-text">
              {error}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Paper 18.1 / 26.1: full-pill segmented control. */}
            <RadioGroup
              value={tab}
              onValueChange={(next: "claude" | "codex" | "json") => setTab(next)}
              aria-label={gt`CLI format`}
              className="inline-flex items-center gap-1 rounded-full border border-pac-action/16 p-1 dark:border-pac-action/12"
            >
              {(
                [
                  ["claude", "Claude Code"],
                  ["codex", "Codex CLI"],
                  ["json", "MCP JSON"],
                ] as const
              ).map(([id, itemLabel]) => (
                <Radio.Root
                  key={id}
                  value={id}
                  className="inline-flex h-7 cursor-pointer items-center justify-center rounded-full px-3 text-xs leading-none font-medium text-pac-muted outline-none transition-colors duration-120 hover:text-pac-fg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus aria-checked:bg-pac-action aria-checked:text-pac-ink"
                >
                  {itemLabel}
                </Radio.Root>
              ))}
            </RadioGroup>

            <Button
              variant="outline"
              size="sm"
              disabled={loading || !props.api}
              onClick={() => void rotateToken()}
            >
              <RefreshCwIcon className={loading ? "animate-spin" : ""} />
              <T>Rotate token</T>
            </Button>
          </div>

          <div className="rounded-pac-card border border-pac-action/12 bg-pac-base p-4">
            <pre className="max-h-44 overflow-auto font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-pac-fg">
              {loading && !data ? gt`Generating scoped token…` : activeSnippet || gt`Offline`}
            </pre>
          </div>

          <div className="flex items-center justify-between gap-4">
            <p className="text-xs text-pac-dim">
              <T>Desktop Spaces and Apps only. Vault secrets stay locked.</T>
            </p>
            <Button
              size="sm"
              disabled={!activeSnippet}
              className="shrink-0"
              onClick={() => void copy(activeSnippet, tab)}
            >
              {copied === tab ? <CheckIcon /> : <CopyIcon />}
              {copied === tab ? <T>Copied</T> : <T>Copy command</T>}
            </Button>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
