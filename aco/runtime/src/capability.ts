/**
 * Whether the server grants thread MCP credentials the "pac" capability. On while the PAC runtime runs
 * (index.ts sets it), so servers without it, and upstream's tests, issue exactly what upstream does.
 * Kept free of imports: mcp/McpSessionRegistry.ts reads it.
 */
let granted = false;

export const pacThreadCapabilityGranted = (): boolean => granted;

export const setPacThreadCapabilityGranted = (value: boolean): void => {
  granted = value;
};
