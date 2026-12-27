import type { AppInstallRequest } from "@t3tools/pac-contracts";

import type { PacDb } from "../store/sqlite.ts";
import { PacHttpError, randomId, sha256, stableJson } from "../util.ts";
import { composeProject, DockerError, type Exec } from "./docker.ts";
import { appSlug, customAppIds, dataVolumeName } from "./manifest.ts";

type CustomInstall = Extract<AppInstallRequest, { custom: unknown }>;

interface Identity {
  id: string;
  slug: string;
  title: string;
  compose: number;
}

// Old uninstalls removed the entire registry entry. Docker labels identify the app ID,
// but many titles shared that ID. Never infer ownership from the ID alone.
export async function inspectCustomData(exec: Exec, name: string) {
  const { legacy, distinct } = customAppIds(name);
  const projects = [legacy, distinct].map((id) => composeProject(appSlug(id)));
  const args = [
    "volume",
    "ls",
    "--filter",
    `name=^(${projects.join("|")})(-data$|_)`,
    "--format",
    '{{.Name}}\t{{.Label "pac.app"}}\t{{.Label "com.docker.compose.project"}}',
  ];
  const result = await exec(args, { timeoutMs: 30_000 });
  if (result.code !== 0) throw new DockerError(args, result);
  return result.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [volume = "", app, project] = line.split("\t");
      return { volume, app, project };
    });
}

const confirmationScope = randomId();

/** Resolve against the registry after the Docker read, synchronously with registering the install. */
export function customInstallId(
  db: PacDb,
  custom: CustomInstall["custom"],
  volumes: Awaited<ReturnType<typeof inspectCustomData>>,
  choice: CustomInstall["legacyData"],
): string {
  const name = custom.name.trim();
  const { legacy, distinct, preferred } = customAppIds(name);
  const slug = appSlug(legacy);
  const other = appSlug(distinct);
  const compose = typeof custom.compose === "string" && custom.compose.trim() !== "";
  const owners = db.all<Identity>(
    `SELECT id, slug, title, json_type(manifest, '$.runtime.compose') IS NOT NULL AS compose
       FROM apps WHERE source = 'custom' AND slug IN (?, ?)
     UNION ALL SELECT id, slug, title, compose FROM retained_custom_apps WHERE slug IN (?, ?)`,
    slug,
    other,
    slug,
    other,
  );
  const known = owners.find((row) => row.title.normalize("NFC") === name.normalize("NFC"));
  if (known && !choice) {
    if (Boolean(known.compose) !== compose)
      throw new PacHttpError(
        409,
        "app_layout_changed",
        "Reinstall this app with its original image or Compose layout.",
      );
    return known.id;
  }

  const occupied = (key: string) =>
    owners.some((row) => row.slug === key) ||
    volumes.some(
      ({ volume }) =>
        volume === dataVolumeName(key) || volume.startsWith(composeProject(key) + "_"),
    );
  const unclaimed = owners.some((row) => row.slug === slug)
    ? []
    : volumes
        .filter(({ volume, app, project }) =>
          compose
            ? project === composeProject(slug) && volume.startsWith(project + "_")
            : app === legacy && volume === dataVolumeName(slug),
        )
        .map(({ volume }) => volume)
        .sort();
  if (unclaimed.length && !known) {
    const confirmation = sha256(stableJson([confirmationScope, legacy, custom, unclaimed]));
    if (
      choice?.confirmation !== confirmation ||
      (choice.action !== "restore" && choice.action !== "fresh")
    ) {
      throw new PacHttpError(
        409,
        "legacy_app_data",
        "Older app data has no recorded title. Choose whether to restore it or start fresh in App Center → Add from Docker.",
        { legacyId: legacy, volumes: unclaimed, confirmation },
      );
    }
    if (choice.action === "restore") return legacy;
  } else if (choice !== undefined) {
    throw new PacHttpError(
      409,
      "legacy_data_changed",
      "App data changed. Review the installation again.",
    );
  }
  if (preferred === legacy && !occupied(slug)) return preferred;
  if (occupied(other))
    throw new PacHttpError(409, "conflict", "Another app already has data at this location.");
  return distinct;
}
