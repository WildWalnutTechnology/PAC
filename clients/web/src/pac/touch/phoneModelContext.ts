import { createContext } from "react";

/** Only active inside the phone chat sheet, including controls supplied by the composer. */
export const PhoneModelContext = createContext(false);

/** Allow room for search, the account row, and price headings above the virtualized rows. */
export function phoneModelListHeight(rows: number, providers: boolean, prices: boolean) {
  const search = 56;
  const accounts = providers ? 54 : 0;
  const heading = prices ? 126 : 0;
  const models = 20 + (prices ? 80 : 56) * Math.max(3, rows);
  return Math.min(540, search + accounts + heading + models);
}
