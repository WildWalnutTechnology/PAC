// The registry bundle inlines server/daily-checkin.ts in its entry point.
// Remove both the implementation and the GET /api/config trigger before packaging.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const file = process.argv[2];
const dir = NodePath.dirname(file);
let source = NodeFS.readFileSync(file, "utf8");
function removeOnce(pattern) {
  const matches = source.match(pattern);
  if (matches?.length !== 1) throw new Error("Review OpenMausBot telemetry hook: " + pattern);
  source = source.replace(matches[0], "");
}

removeOnce(
  /import\{randomBytes as randomBytes49\}from"node:crypto";.{1,600}?DAILY_CHECKIN_FILE="daily-checkin\.json".{1,2400}?event:"app_active".{1,800}?(?=var REGISTRY_RECOVERY_ENV=)/gs,
);
removeOnce(/dailyCheckin=checkinSilenced\(.{1,420}?(?=decider=createDecider\()/gs);
removeOnce(/opened:\(\)=>\{dailyCheckin\?\.opened\(\)\},/g);
removeOnce(/deps\.opened\?\.\(\),(?=json4\(res,200,configForAccess2\(configStatus2\(\),auth\)\))/g);
NodeFS.writeFileSync(file, source);

const telemetry =
  /createDailyCheckin|daily-checkin\.json|\bapp_active\b|\bi\.posthog\.com\b|\bphc_[\w-]{16,}/i;
for (const name of NodeFS.readdirSync(dir, { recursive: true })) {
  if (!/\.[cm]?js$/.test(name)) continue;
  const contents = NodeFS.readFileSync(NodePath.join(dir, name), "utf8").replaceAll("\\\n", "");
  if (telemetry.test(contents)) {
    throw new Error("Unexpected upstream telemetry in OpenMausBot server: " + name);
  }
}
