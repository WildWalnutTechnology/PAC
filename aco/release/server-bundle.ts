/**
 * The MCP SDK imports zod/v3 and zod/v4. zod stays external
 * for upstream's Cursor SDK, and a single executable cannot load an external ESM import, so zod is
 * bundled where the SDK, its zod-to-json-schema or the bundled zod itself imports it.
 */
export const isPacBundledDependency = (id: string, importer: string | undefined): boolean =>
  (id === "zod" || id.startsWith("zod/")) &&
  importer !== undefined &&
  ["/@modelcontextprotocol/sdk/", "/zod-to-json-schema/", "/node_modules/zod/"].some((dir) =>
    importer.includes(dir),
  );

/** Packages isPacBundledDependency may inline: plain JavaScript, no native loader to lose. */
export const PAC_BUNDLED_PACKAGES: ReadonlyArray<string> = ["zod"];
