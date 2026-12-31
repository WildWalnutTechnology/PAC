import { useGT } from "gt-react";

/** Inline loading message for controls shared with desktop panes. */
export function TouchLoading(_props: { readonly page?: boolean }) {
  const gt = useGT();
  return gt`Loading…`;
}
