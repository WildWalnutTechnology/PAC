import type { AssistantCitation } from "@t3tools/contracts";

/** What the PAC @ and / pickers add to the composer's menu items. */
export type PacComposerCommandItem =
  | { id: string; type: "pac-bot"; label: string; description: string }
  | {
      id: string;
      type: "pac-capability";
      kind: "mcp" | "skill";
      /** The MCP server name or the exact key accepted by pac_skills_read. */
      key: string;
      label: string;
      description: string;
      source: string;
    }
  | { id: string; type: "pac-theme"; label: string; description: string }
  | {
      id: string;
      type: "pac-device";
      /** ssh name, also the device argument of the pac_link_* tools. */
      slug: string;
      /** Registration pinned on servers that understand identity-aware references. */
      deviceId?: string;
      os: string | null;
      label: string;
      description: string;
    }
  | {
      id: string;
      /** The computer running this session, either a cloud computer or the Local Agent. */
      type: "pac-here";
      label: string;
      description: string;
    }
  | {
      id: string;
      /** An installed app or the workspace's built-in app creator. */
      type: "pac-app";
      appId: string;
      icon?: string | undefined;
      label: string;
      description: string;
    }
  | {
      id: string;
      /** An earlier reply in this session, added as a quote of its text. */
      type: "pac-output";
      citation: AssistantCitation;
      label: string;
      description: string;
    };
