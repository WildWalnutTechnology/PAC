import { ui } from "./i18n";
import { HttpError, request } from "./api";

export type SavedVersion = {
  id: string; name: string; at: string; by: string; revision: number; docVersion: number; sheetCount: number;
  deletedAt: string | null; expiresAt: string | null;
};
type VersionPage = { versions: SavedVersion[]; unavailable?: number };
export type VersionChange = { name: string } | { deleted: boolean };
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const timestamp = (s: unknown) => typeof s === "string" && Number.isFinite(Date.parse(s));
export const isVersion = (v: SavedVersion) => !!v && typeof v.id === "string" && /^v[a-z0-9]{1,64}$/.test(v.id) &&
  positive(v.revision) && positive(v.docVersion) && positive(v.sheetCount) && typeof v.name === "string" &&
  typeof v.by === "string" && timestamp(v.at) && (!v.deletedAt || timestamp(v.deletedAt)) && (!v.expiresAt || timestamp(v.expiresAt));
const route = (id: string) => "api/workbooks/" + id + "/versions";

// 比较期间只读取最初选择的版本。改名、删除和恢复都会推进 revision。
export async function verifyVersion(id: string, expected: SavedVersion, signal: AbortSignal) {
  const v = await request<SavedVersion>(route(id) + "/" + encodeURIComponent(expected.id) + "/meta", { signal, cache: "no-store" });
  if (!isVersion(v) || v.id !== expected.id || v.deletedAt || v.revision !== expected.revision ||
      v.docVersion !== expected.docVersion || v.at !== expected.at) throw new Error(ui("已保存版本发生变化，请重新选择"));
}

export function versionUrl(id: string, vid?: string) {
  const url = new URL(location.href);
  url.search = "";
  url.hash = "";
  url.searchParams.set("target", id);
  if (vid) url.searchParams.set("version", vid);
  return url.toString();
}

export async function listVersions(id: string, signal: AbortSignal) {
  const result = await request<VersionPage>(route(id), { signal, cache: "no-store" });
  if (!Array.isArray(result.versions) || !result.versions.every(isVersion)) throw new Error(ui("版本列表不完整，请刷新重试"));
  return result;
}

// 网络异常时不能仅凭名称判断版本是否保存成功。按发起人和本次请求标识检查回执。
export async function createVersion(id: string, name: string, expectedVersion: number, key: string) {
  const headers = { "idempotency-key": key };
  const valid = (v: SavedVersion) => isVersion(v) && !v.deletedAt && v.docVersion === expectedVersion;
  try {
    const item = await request<SavedVersion>(route(id), {
      method: "POST", headers, json: { name, expectedVersion }, signal: AbortSignal.timeout(30000),
    });
    if (!valid(item)) throw new Error();
    return item;
  } catch (error) {
    if (error instanceof HttpError && error.status < 500 && error.status !== 408) throw error;
    const receipt = await request<SavedVersion>(route(id) + "/receipt", {
      headers, signal: AbortSignal.timeout(10000), cache: "no-store",
    }).catch(() => null);
    if (receipt && valid(receipt)) return receipt;
    throw new Error(ui("暂时无法确认是否已保存。可用原名称重试，或关闭后刷新版本列表核对"));
  }
}

export async function patchVersion(id: string, current: SavedVersion, patch: VersionChange) {
  const matches = (item: SavedVersion) => isVersion(item) && item.id === current.id && item.revision === current.revision + 1 &&
    ("name" in patch ? item.name === patch.name && !item.deletedAt : !!item.deletedAt === patch.deleted);
  try {
    const item = await request<SavedVersion>(route(id) + "/" + current.id, {
      method: "PATCH", json: { ...patch, expectedRevision: current.revision }, signal: AbortSignal.timeout(30000),
    });
    if (!matches(item)) throw new Error();
    return item;
  } catch (error) {
    if (error instanceof HttpError && error.status < 500 && error.status !== 408) throw error;
    const result = await listVersions(id, AbortSignal.timeout(10000)).catch(() => null);
    const item = result?.versions.find(matches);
    if (item) return item;
    throw new Error(ui("暂时无法确认操作结果，请刷新版本列表核对"));
  }
}
