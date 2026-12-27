import type { AcpAdapterFlavor } from "@t3tools/provider-acp/server/adapter";

// Qwen Code 0.10 sends only the JSON arguments in the title, even for an empty
// input. Only its two option labels identify the MCP call. Keep them display-only.
export const qwenApprovalPresentation: NonNullable<AcpAdapterFlavor["approvalPresentation"]> = (
  request,
  parsed,
) => {
  const title = request.toolCall.title;
  if (parsed.kind !== "other" || !title?.startsWith("{") || !title.endsWith("}")) {
    return undefined;
  }
  const label = (id: string) => {
    const options = request.options.filter((option) => option.optionId === id);
    const [option] = options;
    if (options.length !== 1 || option?.kind !== "allow_always") return undefined;
    return /^Always Allow ([A-Za-z0-9_.-]{1,128})$/.exec(option.name)?.[1];
  };
  const server = label("proceed_always_server");
  const tool = label("proceed_always_tool");
  return server && tool ? { prompt: `${server}.${tool}\n${title}` } : undefined;
};
