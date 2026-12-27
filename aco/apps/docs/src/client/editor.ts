import { DOMSerializer } from "@tiptap/pm/model";
import { yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";
import * as Y from "yjs";
import { schema } from "../shared/schema.js";

export { DocPage } from "./DocPage.js";

// Cached content is a snapshot for display. Only the server initializes the live editor.
export function previewContent(snapshot: Uint8Array) {
  const preview = new Y.Doc();
  try {
    Y.applyUpdate(preview, snapshot);
    const doc = yXmlFragmentToProseMirrorRootNode(preview.getXmlFragment("default"), schema());
    const content = DOMSerializer.fromSchema(doc.type.schema).serializeFragment(doc.content);
    for (const input of content.querySelectorAll("input, button")) input.setAttribute("disabled", "");
    for (const link of content.querySelectorAll("a[href]")) link.removeAttribute("href");
    return content;
  } finally {
    preview.destroy();
  }
}
