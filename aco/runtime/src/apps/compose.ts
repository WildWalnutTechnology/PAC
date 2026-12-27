// oxlint-disable effecttsgo/extends-native-error -- Plain errors outside Effect, like util.ts PacHttpError.
/**
 * 06 · 6.3 / 6.9 compose apps. A compose file is checked (no host access) and rewritten before it runs:
 * own network (internal for network: none), loopback-only publishing, labels, restart, memory limit.
 */
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { isRecord } from "../util.ts";

export interface ComposeRewrite {
  appId: string;
  /** Service that serves the web UI. */
  service: string;
  port: number;
  memoryMb?: number | undefined;
  /** Default network is --internal (no egress). */
  internal: boolean;
  /** Publish the UI port on 127.0.0.1 (runtime on the host, network with egress). */
  publish: boolean;
  /** Legacy shared layout: every service joins this existing network. */
  externalNetwork?: string | undefined;
}

export class ComposeError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(errors.join("; "));
    this.errors = errors;
  }
}

const FORBIDDEN_SERVICE_KEYS = [
  "privileged",
  "network_mode",
  "pid",
  "ipc",
  "userns_mode",
  "cap_add",
  "devices",
  "security_opt",
  "cgroup_parent",
  "volumes_from",
  "uts",
] as const;

const isHostPath = (source: string) =>
  source.startsWith("/") ||
  source.startsWith(".") ||
  source.startsWith("~") ||
  source.includes("$") ||
  /^[A-Za-z]:[\\/]/.test(source);

/** Problems that would let the app reach outside its own container, network and volumes. */
export function checkCompose(doc: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(doc)) return ["the compose file must be a YAML mapping"];
  if (!isRecord(doc.services) || Object.keys(doc.services).length === 0)
    return ["the compose file has no services"];
  for (const [name, raw] of Object.entries(doc.services)) {
    if (!isRecord(raw)) {
      errors.push(`services.${name} must be a mapping`);
      continue;
    }
    for (const key of FORBIDDEN_SERVICE_KEYS) {
      if (raw[key] !== undefined)
        errors.push(`services.${name}.${key} is not allowed (apps cannot reach the host)`);
    }
    if (raw.image === undefined && raw.build === undefined)
      errors.push(`services.${name} needs an image`);
    if (raw.build !== undefined)
      errors.push(`services.${name}.build is not supported; use a published image`);
    for (const volume of Array.isArray(raw.volumes) ? raw.volumes : []) {
      if (typeof volume === "string") {
        const [source, target] = volume.split(":");
        if (target !== undefined && isHostPath(source ?? "")) {
          errors.push(
            `services.${name}.volumes: "${volume}" mounts a host folder; use a named volume`,
          );
        }
        if (/docker\.sock/.test(volume))
          errors.push(`services.${name}.volumes: the Docker socket cannot be mounted`);
      } else if (isRecord(volume)) {
        if (
          volume.type === "bind" ||
          (typeof volume.source === "string" && isHostPath(volume.source))
        ) {
          errors.push(`services.${name}.volumes: bind mounts are not allowed; use a named volume`);
        }
      }
    }
    if (raw.env_file !== undefined)
      errors.push(`services.${name}.env_file is not supported; put variables in environment`);
  }
  if (isRecord(doc.volumes)) {
    for (const [name, volume] of Object.entries(doc.volumes)) {
      if (isRecord(volume) && (volume.driver_opts !== undefined || volume.external !== undefined)) {
        errors.push(`volumes.${name}: driver options and external volumes are not allowed`);
      }
    }
  }
  if (isRecord(doc.networks)) {
    for (const [name, network] of Object.entries(doc.networks)) {
      if (isRecord(network) && network.external !== undefined)
        errors.push(`networks.${name}: external networks are not allowed`);
    }
  }
  return errors;
}

export function parseCompose(text: string): Record<string, unknown> {
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (error) {
    throw new ComposeError([
      `cannot parse the compose file: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
  const errors = checkCompose(doc);
  if (errors.length > 0) throw new ComposeError(errors);
  return doc as Record<string, unknown>;
}

export function composeServices(doc: Record<string, unknown>): string[] {
  return isRecord(doc.services) ? Object.keys(doc.services) : [];
}

/** Unique `image:` references across all services of a compose file. */
export function composeImages(doc: Record<string, unknown>): string[] {
  if (!isRecord(doc.services)) return [];
  const images = new Set<string>();
  for (const service of Object.values(doc.services)) {
    if (isRecord(service) && typeof service.image === "string" && service.image.trim()) {
      images.add(service.image.trim());
    }
  }
  return [...images];
}

/** The compose file PAC actually runs. */
export function rewriteCompose(doc: Record<string, unknown>, options: ComposeRewrite): string {
  const services = doc.services as Record<string, Record<string, unknown>>;
  if (!services[options.service]) {
    throw new ComposeError([
      `runtime.service "${options.service}" is not in the compose file (${Object.keys(services).join(", ")})`,
    ]);
  }
  const out: Record<string, unknown> = {};
  const nextServices: Record<string, unknown> = {};
  for (const [name, service] of Object.entries(services)) {
    const {
      ports: _ports,
      expose: _expose,
      container_name: _name,
      networks: _networks,
      restart: _restart,
      mem_limit: _mem,
      ...rest
    } = service;
    const labels = isRecord(rest.labels)
      ? { ...rest.labels }
      : Array.isArray(rest.labels)
        ? Object.fromEntries(
            (rest.labels as string[]).map((entry) => entry.split("=", 2) as [string, string]),
          )
        : {};
    nextServices[name] = {
      ...rest,
      labels: { ...labels, "pac.app": options.appId },
      restart: "unless-stopped",
      ...(options.memoryMb ? { mem_limit: `${options.memoryMb}m` } : {}),
      networks: ["default"],
      ...(name === options.service && options.publish
        ? { ports: [`127.0.0.1::${options.port}`] }
        : {}),
    };
  }
  out.services = nextServices;
  if (doc.volumes !== undefined) out.volumes = doc.volumes;
  out.networks = options.externalNetwork
    ? { default: { name: options.externalNetwork, external: true } }
    : {
        default: {
          ...(options.internal ? { internal: true } : {}),
          labels: { "pac.app": options.appId },
        },
      };
  return stringifyYaml(out);
}
