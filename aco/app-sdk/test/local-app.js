import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeEvents from "node:events";

// Let the app bind port zero itself. Reserving and releasing a port before spawning races other suites.
export async function startLocalApp(cwd, dir, entry = "src/server/server.js") {
  const child = NodeChildProcess.spawn(process.execPath, [entry], {
    cwd,
    env: {
      ...process.env,
      PORT: "0",
      PAC_LISTEN_HOST: "127.0.0.1",
      PAC_DATA_DIR: dir,
      PAC_MIRROR_DIR: NodePath.join(dir, "no-mirror"),
      PAC_SHEETS_SEED: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-2048);
  });
  try {
    const port = await new Promise((resolve, reject) => {
      let stdout = "";
      const timer = setTimeout(() => reject(new Error("app start timed out")), 15000);
      child.once("error", reject);
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error(`app stopped during startup: ${stderr}`));
      });
      child.stdout.on("data", (chunk) => {
        stdout = (stdout + chunk).slice(-2048);
        const match = /listening on :(\d+)[, ]/.exec(stdout);
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
    });
    const base = `http://127.0.0.1:${port}`;
    const health = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(5000) });
    if (!health.ok) throw new Error("unhealthy app");
    return { child, base };
  } catch (error) {
    await stop(child);
    throw error;
  }
}

export async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const closed = NodeEvents.once(child, "exit");
  const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
  try {
    child.kill("SIGTERM");
    await closed;
  } finally {
    clearTimeout(timer);
  }
}
