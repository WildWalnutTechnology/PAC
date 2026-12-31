/**
 * Routes and types shared by the PAC App (apps/web, apps/desktop) and the PAC runtime modules
 * (apps/server/src/pac). Plain TypeScript, no runtime dependencies. One file per domain; this
 * file only re-exports, so adding to a domain never touches it.
 */
export * from "./common.ts";
export * from "./locale.ts";
export * from "./system.ts";
export * from "./activity.ts";
export * from "./files.ts";
export * from "./nativeDesktopApps.ts";
export * from "./apps.ts";
export * from "./appFailures.ts";
export * from "./desktop.ts";
export * from "./computer.ts";
export * from "./bots.ts";
export * from "./work.ts";
export * from "./workspaceLayout.ts";
export * from "./nodes.ts";
export * from "./toolkit.ts";
export * from "./memory.ts";
export * from "./llm.ts";
export * from "./appImages.ts";
export * from "./appArt.ts";
export * from "./packs.ts";
export * from "./connection.ts";
export * from "./onboarding.ts";
export * from "./settings.ts";
export * from "./harnessCli.ts";
export * from "./cliTools.ts";
export * from "./market.ts";
export * from "./egress.ts";
export * from "./harnessCapabilities.ts";
export * from "./computerLink.ts";
export * from "./remoteScreen.ts";
export * from "./assistance.ts";
export * from "./wakeDevice.ts";
export * from "./space.ts";
export * from "./mentions.ts";
export * from "./cloudSimulator.ts";
export * from "./portability.ts";
