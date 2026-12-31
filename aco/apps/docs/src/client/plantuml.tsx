import { ui } from "./i18n.js";
// PlantUML 代码块：按 PlantUML 标准编码（deflate-raw + 自定义 base64）后交给 PlantUML 服务器渲染 SVG。
import React, { useEffect, useState } from "react";
import "./boardTools.css";

export const PLANTUML_SERVER = "https://www.plantuml.com/plantuml/svg/";

export const PLANTUML_SAMPLE = `@startuml
actor "${ui("用户")}" as User
participant "${ui("文档")}" as Doc
database "${ui("存储")}" as Store
User -> Doc: ${ui("编辑内容")}
Doc -> Store: ${ui("保存")}
Store --> Doc: ${ui("成功")}
Doc --> User: ${ui("已保存")}
@enduml`;

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";

/** PlantUML 的 base64 变体：每 3 字节编码成 4 个字符，末尾不足按 0 补齐。 */
export function plantumlBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i], b2 = bytes[i + 1] ?? 0, b3 = bytes[i + 2] ?? 0;
    out += ALPHABET[b1 >> 2] + ALPHABET[((b1 & 0x3) << 4) | (b2 >> 4)] + ALPHABET[((b2 & 0xf) << 2) | (b3 >> 6)] + ALPHABET[b3 & 0x3f];
  }
  return out;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw" as CompressionFormat));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 返回服务器路径里的编码串。没有 CompressionStream 时退回 PlantUML 支持的 "~h" 十六进制编码。 */
export async function encodePlantUML(code: string): Promise<string> {
  const bytes = new TextEncoder().encode(code);
  if (typeof CompressionStream === "function") {
    try {
      return plantumlBase64(await deflateRaw(bytes));
    } catch {
      /* 落到十六进制编码 */
    }
  }
  return "~h" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function PlantUMLPreview({ code }: { code: string }) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      if (!code.trim()) return live && setSrc("");
      const enc = await encodePlantUML(code);
      if (live) {
        setFailed(false);
        setSrc(PLANTUML_SERVER + enc);
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [code]);
  if (!src) return <div className="mermaid-empty muted">{ui("在上方输入 PlantUML 代码生成图表")}</div>;
  if (failed) return <pre className="mermaid-error">{ui("PlantUML 图表加载失败，请检查语法或网络（{0}）", PLANTUML_SERVER)}</pre>;
  return (
    <div className="plantuml-render">
      <img src={src} alt={ui("PlantUML 图表")} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    </div>
  );
}
