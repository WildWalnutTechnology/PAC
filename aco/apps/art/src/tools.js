import { fontIds } from "../public/fontFamilies.js";
import { randomUUID } from "node:crypto";
import { createMcpServer } from "@t3tools/pac-app-sdk";
import { canvasFor, isId, problem, requireValue } from "./projects.js";

const string = { type: "string" };
const number = { type: "number" };
const expectedVersion = { type: "integer", minimum: 1 };
const layers = {
  type: "array",
  maxItems: 600,
  items: {
    type: "object",
    properties: {
      id: string,
      kind: { enum: ["frame", "rect", "ellipse", "text", "image", "video", "path", "line"] },
      x: number,
      y: number,
      w: number,
      h: number,
      name: string,
      color: string,
      text: string,
      fontSize: number,
      autoWidth: { type: "boolean" },
      font: { enum: fontIds },
      bold: { type: "boolean" },
      italic: { type: "boolean" },
      align: { enum: ["left", "center", "right"] },
      angle: number,
      opacity: number,
      asset: string,
      group: string,
      locked: { type: "boolean" },
      hidden: { type: "boolean" },
      stroke: number,
      strokeColor: string,
      noFill: { type: "boolean" },
      radius: number,
      points: { type: "array", items: { type: "array", items: number } },
    },
    required: ["id", "kind", "x", "y", "w", "h"],
  },
};
const schema = (properties = {}, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
function project(doc, pageId = doc.pageId) {
  const { id, title, version, updatedAt } = doc;
  const { nodes, background } = canvasFor(doc, pageId);
  const pages = doc.pages.map((p) => ({
    id: p.id,
    title: p.title,
    count: (p.nodes ?? doc.nodes).length,
  }));
  return { id, title, version, updatedAt, pageId, pages, nodes, background };
}
const receipt = ({ id, version, updatedAt }) => ({ id, version, updatedAt });

export function artTools(manifest, projects, assets) {
  return createMcpServer({
    name: manifest.id,
    version: manifest.version,
    permissions: manifest.permissions,
    maxBodyBytes: 42 * 1024 * 1024,
    instructions:
      "Open pac.art at the returned project id. Read the latest revision before edits. Render images through ACO media tools, then call place_image with the completed job. Never repeat a generation after a timeout.",
    tools: [
      {
        name: "projects.list",
        description: "列出 PAC Art 的项目、版本、封面和图层数。",
        annotations: { readOnlyHint: true },
        inputSchema: schema(),
        handler: async () => ({ projects: await projects.list() }),
      },
      {
        name: "project.read",
        description:
          "读取项目页面列表、画布和版本。可传 pageId 指定页面，默认读取当前页。图层按从底到顶排列，坐标单位为像素，颜色为 #rrggbb。",
        annotations: { readOnlyHint: true },
        inputSchema: schema({ id: string, pageId: string }, ["id"]),
        handler: async ({ id, pageId }) => project(await projects.read(id), pageId),
      },
      {
        name: "project.create",
        description: "新建 PAC Art 项目，可附带能独立编辑的文字、图形和已有素材图层。",
        inputSchema: schema({ title: string, nodes: layers }, ["title"]),
        handler: async ({ title, nodes = [] }, { visitor }) =>
          receipt(await projects.create({ title, nodes }, visitor)),
      },
      {
        name: "project.edit",
        description:
          "按已读版本重命名项目或编辑指定 pageId 的画布，默认当前页。upsert 中的图层按 id 整个替换或新增，remove 仅接受需要删除的图层 id。不会修改对话。",
        inputSchema: schema(
          {
            id: string,
            expectedVersion,
            pageId: string,
            title: string,
            upsert: layers,
            remove: { type: "array", items: string },
          },
          ["id", "expectedVersion"],
        ),
        handler: async (args, { visitor }) => receipt(await projects.edit(args, visitor)),
      },
      {
        name: "place_image",
        description:
          "把 ACO 已完成的生图任务 job 或可读图片路径 path 放到 pageId 对应的画布，默认当前页。二选一。坐标默认在右侧空白处，建议按原图比例给出 w、h。",
        inputSchema: schema(
          {
            id: string,
            expectedVersion,
            pageId: string,
            job: string,
            path: string,
            x: number,
            y: number,
            w: number,
            h: number,
            name: string,
          },
          ["id", "expectedVersion"],
        ),
        handler: async (
          { id, expectedVersion, pageId, base64, x, y = 0, w = 512, h = 512, name = "图片" },
          { visitor },
        ) => {
          requireValue(isId(id) && Number.isSafeInteger(expectedVersion) && expectedVersion > 0);
          if (typeof base64 !== "string") throw problem(400, "请提供 job 或 path。");
          const page = canvasFor(await projects.read(id), pageId);
          const image = await assets.put([Buffer.from(base64, "base64")], true);
          const layer = {
            id: randomUUID(),
            kind: "image",
            asset: image.id,
            name,
            x: x ?? Math.max(0, ...page.nodes.map((n) => n.x + n.w + 32)),
            y,
            w,
            h,
          };
          const saved = await projects.edit({ id, expectedVersion, pageId, upsert: [layer] }, visitor);
          return { ...receipt(saved), nodeId: layer.id, asset: image.id };
        },
      },
    ],
  });
}
