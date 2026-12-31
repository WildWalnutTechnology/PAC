
import type { DesktopHandback } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { type ReactElement, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";

import { isPacApiError } from "../api";

export function DesktopHandbackDialog(props: {
  readonly title: string;
  readonly trigger: ReactElement;
  readonly paused?: boolean;
  readonly external?: boolean;
  readonly submit: (choice: DesktopHandback) => Promise<unknown>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [decision, setDecision] = useState<DesktopHandback["decision"]>("continue");
  const [completedStep, setCompletedStep] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await props.submit({
        decision,
        ...(decision !== "end" && completedStep.trim()
          ? { completedStep: completedStep.trim() }
          : {}),
        ...(decision !== "end" && note.trim() ? { note: note.trim() } : {}),
      });
      setOpen(false);
      toastManager.add({
        type: "success",
        title:
          decision === "draft"
            ? gt`Draft kept`
            : decision === "end"
              ? gt`Stop requested`
              : gt`Control handed back`,
        ...(decision !== "end" && completedStep.trim()
          ? { description: gt`You completed ${{ step: completedStep.trim() }}` }
          : {}),
      });
    } catch (cause) {
      const message = isPacApiError(cause) ? cause.message : String(cause);
      setError(message);
      // The event stream can close the dialog before a failed handback responds.
      if (!submitButton.current || (isPacApiError(cause) && cause.code === "resume_unconfirmed")) {
        toastManager.add({ type: "error", title: message });
      }
    }
    setBusy(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) setOpen(next);
      }}
    >
      <DialogTrigger render={props.trigger} />
      <DialogPopup
        data-phone-handback=""
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{props.paused ? gt`Resume draft` : gt`Hand back control`}</DialogTitle>
          <DialogDescription>{props.title}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <RadioGroup
            aria-label={gt`Next step`}
            value={decision}
            disabled={busy}
            onValueChange={(value) => {
              if (value === "continue" || value === "draft" || value === "end") setDecision(value);
            }}
          >
            <Label>
              <Radio value="continue" />
              {gt`Continue the task`}
            </Label>
            {!props.paused && (
              <Label>
                <Radio value="draft" />
                {gt`Keep as draft`}
              </Label>
            )}
            <Label>
              <Radio value="end" />
              {gt`End the task`}
            </Label>
          </RadioGroup>
          <p className="text-pac-sm text-pac-muted">
            {decision === "continue"
              ? gt`The agent will check the current screen or app before continuing.`
              : decision === "draft"
                ? gt`Stop this run and keep the windows open. The agent will wait for you to resume.`
                : gt`Stop this task without asking the agent to continue. Your windows stay open.`}
          </p>
          {decision !== "end" && !props.paused && !props.external && (
            <>
              <label className="grid gap-2 text-pac-sm text-pac-fg">
                {gt`Step you completed (optional)`}
                <Input
                  maxLength={240}
                  disabled={busy}
                  value={completedStep}
                  onChange={(event) => setCompletedStep(event.target.value)}
                />
              </label>
              <label className="grid gap-2 text-pac-sm text-pac-fg">
                {gt`Note for the agent (optional)`}
                <Textarea
                  maxLength={1000}
                  rows={3}
                  disabled={busy}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
            </>
          )}
          {error && (
            <p role="alert" className="text-pac-sm text-pac-bad-text">
              {error}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button disabled={busy} variant="outline" onClick={() => setOpen(false)}>
            {(gt`Cancel`)}
          </Button>
          <Button
            ref={submitButton}
            disabled={busy}
            variant={decision === "end" ? "destructive-outline" : "default"}
            onClick={() => void confirm()}
          >
            {decision === "draft"
              ? gt`Keep draft`
              : decision === "end"
                ? gt`End task`
                : gt`Continue`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
