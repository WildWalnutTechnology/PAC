import { createContext } from "react";

/** The sign-in method picked before the account existed, so its sign-in step starts on it. */
export const PreferredSignInMethod = createContext<string | null>(null);
