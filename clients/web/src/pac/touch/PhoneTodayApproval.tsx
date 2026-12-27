import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import {
  approvalTextParts,
  type ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { ComposerPendingApprovalActions } from "~/components/chat/ComposerPendingApprovalActions";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

/** Only a single, fully displayable command can be answered from the widget.
 * Requests that need more context keep the full conversation approval flow. */
export function PhoneTodayApproval({
  thread,
  children,
}: {
  thread: ScopedThreadRef;
  children: ReactNode;
}) {
  const canRespond = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(thread));
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  return (
    <TodayApprovalCard
      thread={thread}
      respond={respond}
      canRespond={canRespond}
      approvals={pending?.approvals ?? []}
    >
      {children}
    </TodayApprovalCard>
  );
}

type Respond = (command: {
  environmentId: ScopedThreadRef["environmentId"];
  input: {
    threadId: ScopedThreadRef["threadId"];
    requestId: ThreadPendingApproval["requestId"];
    decision: "accept" | "decline";
  };
}) => Promise<AtomCommandResult<unknown, unknown>>;

export function TodayApprovalCard({
  thread,
  respond,
  canRespond,
  approvals,
  children,
}: {
  thread: ScopedThreadRef;
  respond: Respond;
  canRespond: boolean;
  approvals: readonly ThreadPendingApproval[];
  children: ReactNode;
}) {
  const approval = approvals.length === 1 ? approvals[0] : undefined;
  const command = approval?.detail;
  if (
    !canRespond ||
    !approval ||
    approval.requestKind !== "command" ||
    approval.responseCapability !== "live" ||
    approval.reason ||
    approval.fullAccessOverride ||
    approval.pushHooks ||
    approval.appName ||
    !command?.trim() ||
    command.length > 128 ||
    /[\n\t]/u.test(command)
  )
    return children;
  const text = approvalTextParts(command);
  if (text.hiddenLength || text.parts.some((part) => part.named)) return children;
  const options = approval.options?.filter(
    (option) => option.decision === "accept" || option.decision === "decline",
  );
  if (
    options &&
    (!options.some((option) => option.decision === "accept") ||
      !options.some((option) => option.decision === "decline") ||
      options.length !== 2 ||
      options.some((option) => option.warning || option.scope))
  )
    return children;
  return (
    <Decision
      key={approval.requestId}
      thread={thread}
      approval={approval}
      detail={command}
      respond={respond}
      options={options}
    />
  );
}

function Decision({
  thread,
  approval,
  detail,
  respond,
  options,
}: {
  thread: ScopedThreadRef;
  approval: ThreadPendingApproval;
  detail: string;
  respond: Respond;
  options: ThreadPendingApproval["options"];
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div data-today-approval="">
      <code dir="ltr">{detail}</code>
      <div>
        <ComposerPendingApprovalActions
          environmentId={thread.environmentId}
          requestId={approval.requestId}
          canRespond
          isResponding={busy}
          options={
            options ?? [
              { decision: "decline", label: gt`Decline` },
              { decision: "accept", label: gt`Allow once` },
            ]
          }
          onRespondToApproval={async (requestId, decision) => {
            if (
              busy ||
              requestId !== approval.requestId ||
              (decision !== "accept" && decision !== "decline")
            )
              return;
            setBusy(true);
            setError(null);
            const result = await respond({
              environmentId: thread.environmentId,
              input: { threadId: thread.threadId, requestId, decision },
            });
            if (result._tag === "Failure") {
              if (!isAtomCommandInterrupted(result)) {
                const failure = squashAtomCommandFailure(result);
                setError(
                  failure instanceof Error
                    ? failure.message
                    : gt`Failed to submit approval decision.`,
                );
              }
              setBusy(false);
            }
            return result;
          }}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
