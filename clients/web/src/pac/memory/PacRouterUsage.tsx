import type { ReactNode } from "react";
import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import { getActiveLocale } from "~/i18n/messages";
import { isPacProduct, isPacWeb } from "../product";
import { usePacComputer } from "../usePacApi";
import {
  creditSummary,
  type BalanceRefresh,
  MemoryBalance,
  useAccountApiBalance,
  useMemoryBalance,
} from "./MemoryBalance";

export function useRouterBalance(enabled: boolean, refresh?: BalanceRefresh) {
  const snapshot = usePacSnapshot();
  const bridge = pacBridge();
  const { computer } = usePacComputer();
  const account = snapshot?.account;
  const user = enabled && isPacProduct() && account?.status === "signed-in" ? account.user : null;
  const read = user ? bridge?.getApiBalance : undefined;
  const direct = useAccountApiBalance(user?.email, read, refresh);
  const fromComputer = enabled && !read && !!computer && (!!user || isPacWeb());
  const remote = useMemoryBalance(fromComputer, refresh);
  if (read) {
    const checkout = bridge?.apiCheckout;
    return {
      scope: user?.email,
      resource: direct,
      readUsage: bridge?.getApiUsage,
      ...(checkout
        ? { account: { offer: direct.data, checkout: () => checkout(getActiveLocale()) } }
        : {}),
    };
  }
  return fromComputer ? { scope: computer?.environmentId, resource: remote } : null;
}

interface RouterUsageOptions {
  readonly pooled?: boolean;
  readonly renderUnavailable?: ((content: ReactNode) => ReactNode) | undefined;
}
export function PacRouterUsage(props: RouterUsageOptions) {
  return isPacProduct() ? <RouterAccount {...props} /> : null;
}

function RouterAccount({ pooled = false, renderUnavailable }: RouterUsageOptions) {
  const balance = useRouterBalance(true);
  if (!balance) return renderUnavailable?.(null) ?? null;
  const { scope, ...props } = balance;
  const content = (
    <div
      key={scope}
      className={pooled ? "mb-2 min-w-0" : "mb-4 min-w-0 border-b border-foreground/8 pb-1"}
    >
      <MemoryBalance router layout={pooled ? "pooled" : "details"} {...props} />
    </div>
  );
  return renderUnavailable && !creditSummary(props.resource) ? renderUnavailable(content) : content;
}
