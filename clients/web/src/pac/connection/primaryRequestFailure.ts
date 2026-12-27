import type { MarkedText } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react";

import type { PrimaryEnvironmentRequestError } from "../../environments/primary/auth";

export function primaryRequestFailure({
  operation,
  status,
}: Pick<PrimaryEnvironmentRequestError, "operation" | "status">): MarkedText {
  switch (operation) {
    case "fetch-session-state":
      return [msg`Could not check your sign-in status (HTTP ${{ status }}).`];
    case "exchange-bootstrap-credential":
      return [msg`Could not complete sign-in (HTTP ${{ status }}).`];
    case "fetch-environment-descriptor":
      return [msg`Could not load environment details (HTTP ${{ status }}).`];
    case "create-pairing-credential":
      return [msg`Could not create a pairing link (HTTP ${{ status }}).`];
    case "list-pairing-links":
      return [msg`Could not load pairing links (HTTP ${{ status }}).`];
    case "revoke-pairing-link":
      return [msg`Could not revoke the pairing link (HTTP ${{ status }}).`];
    case "list-client-sessions":
      return [msg`Could not load active sessions (HTTP ${{ status }}).`];
    case "revoke-client-session":
      return [msg`Could not end this session (HTTP ${{ status }}).`];
    case "revoke-other-client-sessions":
      return [msg`Could not end the other sessions (HTTP ${{ status }}).`];
  }
}
