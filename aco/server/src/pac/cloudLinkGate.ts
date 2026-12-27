import * as NodeNet from "node:net";

/** The port in `t3 __cloud-link-gate <port>`, what sshd runs for a linked cloud computer. */
export function cloudLinkGatePort(args: readonly string[]): number | undefined {
  const [command, port] = args;
  return args.length === 2 && command === "__cloud-link-gate" && /^[1-9]\d{0,4}$/u.test(port!)
    ? Number(port)
    : undefined;
}

/** Joins the ssh session to the gate, like the `node -e` script of builds that are not packaged. */
export function joinCloudLinkGate(port: number): void {
  const socket = NodeNet.connect(port, "127.0.0.1");
  socket.setNoDelay();
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
  for (const end of [socket, process.stdin, process.stdout]) end.on("error", () => process.exit(1));
  socket.on("close", () => process.exit(0));
}
