import type { PacSnapshot } from "@t3tools/pac-bridge";

import { readPacSnapshot, subscribePacSnapshot, usePacSnapshot } from "../account/pacAccountStore";

/** The signed-in PAC account as the shell shows it (avatar, per-account sidebar prefs). */
export interface PacAccount {
  /** Stable per account; the email, which is what the account bridge identifies people by. */
  readonly id: string;
  readonly name: string | null;
  readonly email: string;
  /** The account's own picture (a URL or its bytes as a data URL); null when it has none. */
  readonly avatar: string | null;
}

const accounts = new WeakMap<PacSnapshot, PacAccount | null>();

/** The account of a bridge snapshot; null unless signed in. Same object for the same snapshot. */
export function pacAccountOf(snapshot: PacSnapshot | null): PacAccount | null {
  if (snapshot === null) return null;
  const cached = accounts.get(snapshot);
  if (cached !== undefined) return cached;
  const user = snapshot.account.status === "signed-in" ? snapshot.account.user : null;
  const email = user?.email.trim() ?? "";
  const name = user?.name?.trim() ?? "";
  const avatar = user?.avatar?.trim() ?? "";
  const account =
    email === ""
      ? null
      : {
          id: email,
          name: name === "" ? null : name,
          email,
          avatar: avatar === "" ? null : avatar,
        };
  accounts.set(snapshot, account);
  return account;
}

export function pacAccountInitial(
  account: Pick<PacAccount, "name" | "email"> | null,
): string | null {
  const first = Array.from(account?.name ?? account?.email ?? "")[0];
  return first === undefined ? null : first.toLocaleUpperCase();
}

export const readPacAccount = (): PacAccount | null => pacAccountOf(readPacSnapshot());

export const subscribePacAccount = subscribePacSnapshot;

export function usePacAccount(): PacAccount | null {
  return pacAccountOf(usePacSnapshot());
}
