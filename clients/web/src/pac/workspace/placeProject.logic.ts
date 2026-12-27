import type { PacComputerLinkState } from "@t3tools/pac-contracts";

import { findPacLinkedPlace } from "./computerLink.logic";
import {
  pacPlaceKeyForComputer,
  pacPlaceKeyForDevice,
  type PacWorkPlace,
} from "./workPlaces.logic";

/**
 * The new-session target as one choice: first the computer (a cloud computer or a device), then a
 * project on it. A device's projects are the link folders on the cloud computer that works on it;
 * the device's own link folder stands for "no project" there, as a scratch folder does on a computer.
 */
export interface PacPlaceProjectInput {
  readonly environmentId: string;
  readonly workspaceRoot: string;
}

type Links = Readonly<Record<string, Pick<PacComputerLinkState, "devices"> | null>>;

export interface PacProjectPlace {
  /** `env:<id>` or `dev:<slug>`, as `buildPacWorkPlaces` keys its rows. */
  readonly placeKey: string;
  /** The folder is the device's own link folder: working on the device without a project. */
  readonly isDeviceRoot: boolean;
}

/** Which row of the computer list a project belongs to. */
export function pacProjectPlace(project: PacPlaceProjectInput, links: Links): PacProjectPlace {
  const linked = findPacLinkedPlace(links[project.environmentId], project.workspaceRoot);
  if (linked === null) {
    return { placeKey: pacPlaceKeyForComputer(project.environmentId), isDeviceRoot: false };
  }
  const root = project.workspaceRoot.replace(/\/+$/u, "");
  return {
    placeKey: pacPlaceKeyForDevice(linked.device.slug),
    isDeviceRoot: root === linked.device.folder.replace(/\/+$/u, ""),
  };
}

/** The projects each computer row lists, in the order given; device link folders are left out. */
export function groupPacProjectsByPlace<P extends PacPlaceProjectInput>(
  projects: ReadonlyArray<P>,
  links: Links,
): ReadonlyMap<string, ReadonlyArray<P>> {
  const byPlace = new Map<string, P[]>();
  for (const project of projects) {
    const place = pacProjectPlace(project, links);
    if (place.isDeviceRoot) continue;
    const list = byPlace.get(place.placeKey);
    if (list) list.push(project);
    else byPlace.set(place.placeKey, [project]);
  }
  return byPlace;
}

/**
 * The computer row a session is on: its project's place, else the computer it runs on. When that
 * row is not in the list (a computer that went away), the first row that can take work.
 */
export function pacCurrentPlaceKey(input: {
  readonly places: ReadonlyArray<Pick<PacWorkPlace, "key" | "available">>;
  readonly project: PacPlaceProjectInput | null;
  readonly environmentId: string;
  readonly links: Links;
}): string | null {
  const key =
    input.project !== null
      ? pacProjectPlace(input.project, input.links).placeKey
      : pacPlaceKeyForComputer(input.environmentId);
  if (input.places.some((place) => place.key === key)) return key;
  return input.places.find((place) => place.available)?.key ?? null;
}
