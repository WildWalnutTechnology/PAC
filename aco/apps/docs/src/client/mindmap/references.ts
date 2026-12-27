import { createContext } from "react";
import type { References } from "@t3tools/pac-mindmap";

export const MindReferences = createContext<References | undefined>(undefined);
