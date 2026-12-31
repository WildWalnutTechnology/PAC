// oxlint-disable effecttsgo/node-builtin-import -- The main process owns the loopback credential boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import {
  type PacAccountClient,
  PacAccountError,
  type PacRelayTicket,
} from "@t3tools/pac-account/client";

interface Grant {
  readonly id: string;
  readonly revision: number;
  node: { readonly ready: Promise<string> } | undefined;
  first: PacRelayTicket | undefined;
}

/** Give ProxyCommand a narrowly scoped capability. Account credentials stay in Electron. */
export class RelayBroker {
  readonly #grants = new Map<string, Grant>();
  readonly #issue: PacAccountClient["relayTicket"];
  readonly #now: () => number;
  #listener: Promise<{ server: NodeHttp.Server; port: number }> | undefined;

  constructor(issue: PacAccountClient["relayTicket"], now: () => number = Date.now) {
    this.#issue = issue;
    this.#now = now;
  }

  async grant(id: string, revision: number, first?: PacRelayTicket, node?: Grant["node"]) {
    const [capability, grant] = this.#register(id, revision, first, node);
    const { port } = await (this.#listener ??= this.#listen().catch((cause) => {
      this.#listener = undefined;
      throw cause;
    }));
    if (this.#grants.get(capability) !== grant) throw new Error("Connection policy changed.");
    return { brokerPort: port, capability };
  }

  // A long-lived ProxyCommand also needs the broker after a catalog refresh.
  // Keep one capability per computer only while the login, revision and
  // access to the private node are unchanged. Sign-out calls revoke().
  #register(id: string, revision: number, first?: PacRelayTicket, node?: Grant["node"]) {
    for (const [key, current] of this.#grants) {
      if (current.id !== id) continue;
      if (current.revision === revision && Boolean(current.node) === Boolean(node)) {
        current.first = first ?? current.first;
        current.node = node;
        return [key, current] as const;
      }
      this.#grants.delete(key);
    }
    const capability = NodeCrypto.randomBytes(32).toString("hex");
    const grant = { id, revision, first, node };
    this.#grants.set(capability, grant);
    return [capability, grant] as const;
  }

  revoke(id: string) {
    for (const [key, grant] of this.#grants) if (grant.id === id) this.#grants.delete(key);
  }

  async #take(grant: Grant, canResume?: () => boolean) {
    // Concurrent spawns may share this capability but never a one-use credential.
    const first = grant.first;
    grant.first = undefined;
    if (
      first &&
      first.connectionRevision === grant.revision &&
      first.expiresAt > this.#now() + 5_000
    )
      return first;
    return canResume
      ? this.#issue(grant.id, grant.revision, { canResume })
      : this.#issue(grant.id, grant.revision);
  }

  async close() {
    this.#grants.clear();
    const listener = this.#listener;
    this.#listener = undefined;
    const server = (await listener?.catch(() => undefined))?.server;
    server?.close();
    server?.closeAllConnections();
  }

  #listen(): Promise<{ server: NodeHttp.Server; port: number }> {
    return new Promise((resolve, reject) => {
      const server = NodeHttp.createServer({ maxHeaderSize: 2048 }, (req, res) => {
        const key = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/u)?.[1];
        const grant = key && this.#grants.get(key);
        if (!grant || req.method !== "POST" || req.headers.origin !== undefined) {
          res.writeHead(403).end();
          return;
        }
        let response: Promise<unknown>;
        const node = grant.node;
        if (req.url === "/ticket") {
          response = this.#take(
            grant,
            req.headers["x-pac-ssh-stream"] === "resume"
              ? () => !res.destroyed && this.#grants.get(key) === grant
              : undefined,
          );
        } else if (req.url === "/socks" && node) {
          // This resolves only the already authorized node startup. It cannot
          // start a node, request a ticket, or accept a destination from SSH.
          response = node.ready.then((socks) => {
            const port = /^127\.0\.0\.1:([1-9]\d{0,4})$/u.exec(socks)?.[1];
            if (!port || Number(port) > 65535) throw new Error("Device node unavailable.");
            return { socks };
          });
        } else {
          res.writeHead(403).end();
          return;
        }
        void response
          .then((value) => {
            if (res.destroyed) return;
            if (this.#grants.get(key) !== grant || (req.url === "/socks" && node !== grant.node)) {
              res.writeHead(403).end();
              return;
            }
            res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify(value));
          })
          .catch((cause: unknown) => {
            if (res.destroyed) return;
            // A revoked grant or a rate limit must also stop a live tunnel's
            // recovery. Never forward the account service's response body.
            if (this.#grants.get(key) !== grant) {
              res.writeHead(403).end();
              return;
            }
            if (cause instanceof PacAccountError) {
              if (cause.status === 429 || cause.code === "connection_busy") {
                res.writeHead(429).end();
                return;
              }
              if (
                cause.failure !== "unreachable" ||
                cause.code === "transport_policy" ||
                cause.status === 401 ||
                cause.status === 403 ||
                cause.status === 409
              ) {
                res.writeHead(403).end();
                return;
              }
            }
            res.writeHead(503).end();
          });
      });
      server.maxConnections = 32;
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address === "object") resolve({ server, port: address.port });
        else {
          server.close();
          reject(new Error("Relay broker unavailable."));
        }
      });
    });
  }
}
