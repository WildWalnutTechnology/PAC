import { AppsService } from "../../../runtime/src/apps/manager.ts";
import { homedir } from "node:os";
import { join } from "node:path";

// One-computer installation uses ACO's own catalog installer and keeps the original app ID and data volume.
const appId = "custom.pac-slides";
const home = homedir();
const service = new AppsService({
  homeDir: home,
  dataDir: process.env.PAC_DATA_DIR || join(home, ".t3", "pac"),
  catalogDir: join(home, ".local", "share", "pac-slides", "catalog"),
  log: { info: console.log, warn: console.warn, error: console.error },
  healthTimeoutMs: 120000,
});
try {
  const entry = service.catalogEntries().find((e) => e.manifest.id === appId);
  if (
    !entry ||
    entry.manifest.data?.mounts?.length !== 1 ||
    entry.manifest.data.mounts[0] !== "~/Documents/演示文稿:/presentations" ||
    !/^pac-local\/slides:[0-9.]+$/.test(entry.manifest.runtime?.image ?? "")
  )
    throw new Error("独立应用清单与文稿目录不匹配。");
  if (process.argv[2] === "--install") {
    if (service.get(appId))
      throw new Error("请先通过 ACO 停止旧版并保留数据卷。");
    const app = await service.install({ id: appId }, { wait: true });
    if (app.state !== "running") throw new Error(app.error || app.state);
    await service.refreshTools(appId);
  } else if (process.argv[2] === "--upgrade") {
    const app = await service.upgrade(appId, {
      version: entry.manifest.version,
    });
    if (app.state !== "running") throw new Error(app.error || app.state);
    await service.refreshTools(appId);
  } else if (process.argv[2] !== "--check")
    throw new Error("请选择 --check、--install 或 --upgrade。");
  console.log(
    JSON.stringify({
      app: appId,
      version: entry.manifest.version,
      mount: entry.manifest.data.mounts[0],
    }),
  );
} finally {
  service.close();
}
