/**
 * Every PAC runtime module, in start order. The adapter (index.ts) mounts what is listed here; a new
 * module is one import and one entry. Keep `toolkit` first: other modules' tools go through it.
 */
import { botsModule } from "./bots/module.ts";
import { cliToolsModule } from "./cli-tools/module.ts";
import { appsModule } from "./apps/module.ts";
import { cloudSimulatorModule } from "./cloud-simulator/module.ts";
import { computerModule } from "./computer/module.ts";
import { computerLinkModule } from "./computer-link/module.ts";
import { egressModule } from "./egress/module.ts";
import { desktopShellModule } from "./desktop-shell/module.ts";
import { environmentModule } from "./environment/module.ts";
import { ingressModule } from "./ingress/module.ts";
import { filesModule } from "./files/module.ts";
import type { PacModule } from "./module.ts";
import { onboardingModule } from "./onboarding/module.ts";
import { packsModule } from "./packs/module.ts";
import { connectionModule } from "./connection/module.ts";
import { portabilityModule } from "./maintenance/portability.ts";
import { maintenanceModule } from "./maintenance/module.ts";
import { llmModule } from "./llm/module.ts";
import { createMailModule } from "./mail/native.ts";
import { memoryModule } from "./memory/module.ts";
import { nodesModule } from "./nodes/module.ts";
import { notificationsModule } from "./notifications/module.ts";
import { secretsModule } from "./secrets/module.ts";
import { skillsModule } from "./skills/module.ts";
import { createSpaceModule } from "./space/module.ts";
import { sessionsModule } from "./maintenance/sessions.ts";
import { harnessModule } from "./harness/module.ts";
import { harnessCapabilitiesModule } from "./harness-capabilities/module.ts";
import { systemModule } from "./system/module.ts";
import { toolkitModule } from "./toolkit/module.ts";
import { webAccessModule } from "./web-access/module.ts";
import { workspaceLayoutModule } from "./workspace-layout/module.ts";

export const pacModules: PacModule[] = [
  { ...toolkitModule, critical: true },
  { ...systemModule, critical: true },
  cloudSimulatorModule,
  environmentModule,
  ingressModule,
  webAccessModule,
  // Before bots and computer: a Bot with an 出口 IP needs its proxy before its first run.
  { ...egressModule, critical: true },
  { ...botsModule, critical: true, requires: ["toolkit", "egress"] },
  { ...filesModule, critical: true },
  onboardingModule,
  workspaceLayoutModule,
  appsModule,
  { ...desktopShellModule, requires: ["toolkit", "apps"] },
  createSpaceModule(),
  { ...computerModule, requires: ["egress"] },
  nodesModule,
  skillsModule,
  memoryModule,
  llmModule,
  { ...connectionModule, critical: true },
  computerLinkModule,
  { ...maintenanceModule, critical: true },
  notificationsModule,
  createMailModule(),
  { ...secretsModule, critical: true },
  sessionsModule,
  portabilityModule,
  harnessModule,
  cliToolsModule,
  harnessCapabilitiesModule,
  // After toolkit and skills: a pack is one of each.
  { ...packsModule, requires: ["toolkit", "skills"] },
];
