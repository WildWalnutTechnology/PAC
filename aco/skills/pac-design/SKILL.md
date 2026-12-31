---
name: pac-design
description: Draw and refine visual designs in PAC Design (pac.paper) - posters, landing pages, app screens, dashboards, social images, brand sheets - with nested Auto Layout frames, motion, shaders and pictures generated through PAC Router. Use whenever the user asks to design, draw, restyle, restore a screenshot, or change something on the design canvas.
metadata:
  pac:
    requires: [pac_desktop_open, pac_call]
---

# Designing in PAC Design

Build editable designs with **nested Auto Layout frames by default**. Plan the frame tree before drawing. Make each group that moves, resizes or repeats together a named frame. Preserve the user's content and reading order.

## 1. Open the canvas and read the brief

- Call `pac_desktop_open(appId="pac.paper")` first. Use the tools and arguments the installed app actually offers through `pac_call`. Keep the same desktop throughout the task.
- For “this”, “here”, or “the selected one”, call `get_selection` before switching files. Check the document, page, selection and revision. Read an existing design with `get_screenshot`, `get_tree_summary` and `get_jsx`. Keep ids, names, locks and unrelated layers intact. If the file changes, read it again before applying your edits.
- For a new design, call `create_document` with a `pageName` that says what the page holds, then `pac_desktop_open(appId="pac.paper", target="<docId>")`. The open editor supplies browser measurements, previews and screenshots.
- Preserve supplied copy, dimensions, language, branding and assets. When matching a reference, measure the grid, margins, type sizes, radii and colours first. Compare at the same size.
- Read `get_design_guide` for `layout` and `example` before the first `write_html`. Consult `type`, `motion`, `components`, `studies` and `review` as needed.

## 2. Choose a visual direction

- Decide what the viewer should see first. Let one strong image, piece of lettering or graphic carry the idea. Match the scale and spacing of secondary elements to the reading distance. Check the composition at thumbnail size.
- Use bundled fonts that cover the requested language. Test the longest real line in the chosen font before building repeated elements. Keep small text off busy parts of a picture.
- Preserve `lang` on imported HTML. For new work set it on the top-level frame to match the copy, such as `<main lang="zh-CN">`. Mark a language change inside a line with a span so the browser can choose the right regional glyphs.
- On a **fresh page**, `write_html({id, template:"brew"})` creates an editable responsive product grid. Other examples include `fold` for an editorial site, `ridge` for a landscape poster and `luna` for a mobile screen. Study the layout, then tailor the typography, artwork, copy and movement to the brief. Keep example content out of the final work.

## 3. Get the picture first, when there is one

Choose photography, illustration, typography or a shader according to the subject. A product photograph should show the actual product.

1. Use `place_image` with the supplied `path` through PAC. To fill an existing layer, pass its document id and `nodeId`. Read the rendered box before choosing an aspect ratio. Use `fit:"contain"` for logos or `fit:"cover"` for a photograph that can be cropped.
2. When generation is appropriate, `pac_media_generate(kind="image", prompt, aspect_ratio)` may use credits. Follow the user's budget and the tool's approval flow. Plan one strong picture. Specify the composition, light, framing and space needed for text. Typeset the text separately.
3. Poll `pac_llm_status` with the returned id. Keep the same job across waits. Never resubmit on an ambiguous timeout.
4. Once complete, `place_image` with `job` returns `src`. Inspect the result. Use its colours in the design and its returned address in `<img src="api/assets/...">`. Verify the crop at both wide and narrow widths.

If generation is off, declined or fails, redesign so that no picture is needed. Never leave an empty frame or fake a photo with gradients. Say so in the final message.

## 4. Build the frame tree from the page down

- Give each screen one named root. A typical hierarchy is **page → section → list → row → text stack + action**. Inside the stack put the title and description. Inside the button put the icon and label. Group by behavior. A frame can be transparent. Avoid extra painted cards and wrappers around individual leaves.
- Use `write_html` with nested elements and meaningful `data-name` values. Give each structural frame its own `display:flex` or `display:grid`. Write one section at a time into its intended parent. Put the fill, gap, padding and alignment on the frame. Keep normal text, icons and controls in flow at every level.
- Name everything as you create it. Set `data-name` on every frame, icon and picture, such as “Title bar”, “Scheduled tasks” or “Save button”. Write names in the language the user writes to you in: English for an English user, Chinese for a Chinese user. The examples in this guide do not decide the language. Never leave a CSS class, “Container” or “Page 1” in the layer list. Name each artboard for its screen or state and pass a real `name` to `manage_pages`. When a result contains `naming`, rename those layers and pages immediately with `rename_document({id,layers:{nodeId:name},pages:{pageId:name}})`. On builds without `layers`, use `patch_node` and `manage_pages`.
- Give the root an explicit width. Let inner sections fill the available width and hug their content vertically. Use `flex-direction:column` on stacks, `flex:1;min-width:0` on text groups next to actions, and `flex:none` with padding on controls. Use Grid for shared columns and wrap for variable-length rows. Use fixed dimensions for a viewport, print, or a known-size asset.
- To import an existing page with local pictures, call `place_image({path})` once per original file. Map each relative image reference to its returned `src` in `write_html({id, html, assets:{"assets/cover.png":src}})`. An incomplete map fails before any layers change. Resolve the missing references and retry.
- Use absolute positioning only for deliberate overlap such as artwork, a floating badge or a pinned overlay. Attach it to the nearest relevant frame. Keep the rest of the composition in Auto Layout. When preserving source HTML or exact free placement, use `layout:"preserve"` if the installed `write_html` supports it.
- To repair loose layers, work **inside out**. Call `auto_layout({id,nodeIds:[title,description],name:"Copy",direction:"column",gap:4,height:"hug"})`, then use its returned `frameId` with the action to make a row. Group related rows in their section. For a free frame call `auto_layout({id,nodeIds:[frame]})`. For an existing flow, send only the fields to change.
- Check the inferred child margins before normalizing distinct gaps. For extra space above one heading, use `items:[{nodeId:heading,margin:[16,0,0,0]}]` in `auto_layout`. The order is top, right, bottom, left. Set `margin:0` to clear all four sides.
- Set each axis independently. A number gives pixels, `"fixed"` freezes the rendered size, `"hug"` fits text or a layout container, and `"fill"` uses space in a parent flow. Avoid making the parent hug an axis when all children fill that axis.
- A wrapping row of cards can use `auto_layout({id,nodeIds:[frame],direction:"row",width:720,height:"hug",padding:[24,32,24,32],gap:16,wrap:true,wrapGap:28,alignContent:"start",items:[{nodeId:card,width:280,height:"hug",shrink:false}]})`. The card here is itself a layout frame. Padding starts at the top and proceeds clockwise.
- A responsive grid can use `auto_layout({id,nodeIds:[frame],grid:{columns:"repeat(auto-fit, minmax(min(100%, 290px), 1fr))",columnGap:20,rowGap:32},items:[{nodeId:card,width:"fill",minWidth:0}]})`. Check a partial last row. Use `colSpan`, `rowSpan`, `column` or `row` for exceptions.
- Move a child with `move_nodes` and `index` to keep it in flow. Supplying coordinates makes it absolute. Use `remove:true` on `auto_layout` with the file open to preserve the rendered positions.
- To keep a badge inset from a responsive card’s corner, position it once using `move_nodes` with coordinates. Apply `patch_node({id,nodeId:badge,patch:{constraintsX:"right",constraintsY:"top"}})`. Use `"stretch"` to preserve both insets along an axis. Check the result on the narrowest and widest artboards.
- For rotated or mirrored cards, check `get_node_info` with the artboard open. When `layoutSource` is `browser`, `bounds` gives the parent-relative box before rotation. Use `worldBounds` for visible extents on the canvas.
- For repeated linked items, use `manage_components` to create a main component, instantiate it and override text, colour or visibility. A child frame can hold another component via `{layerId:icon,slotId:leafMark}`. Use `slotId:null` to restore it. Unique layer names help preserve overrides during a swap. Use `duplicate_nodes` for independent copies.
- Use `<svg data-editable="true">` for native paths. Keep complex masks and artwork with embedded type as one SVG if converting would alter the appearance.

## 5. Direct the motion

- Design the settled frame first. Give the focal point one entrance, then reveal supporting details in reading order. Let an ambient loop serve the subject. Keep reading text still after its entrance.
- Author movement with `data-motion`, CSS keyframes or `set_motion({id,nodeIds:[headline],mode:"set",motions:["words 1s .2s"]})`. For Chinese headlines, try the letters preset. On supported builds, `set_motion({id,nodeIds:[frame],mode:"auto"})` fills missing motion while preserving authored tracks. Respect a request for a still with `motion:"none"` and omit authored animation.
- Replay the selected frame. Check timing, movement at the edges and the reduced-motion view. A settled screenshot cannot confirm playback.

## 6. Check, fix, look again

1. Check `layout.suggestions` when returned by `write_html` and `review_design`. Inspect `get_tree_summary({id,measure:true})` from root to leaf. Verify actual nested frames, grouping and in-flow children at each level. Repair flat content or unintended absolute positioning, then read the tree again. If `layoutSource` is not `browser`, reopen the file before trusting geometry.
2. For a responsive page, call `review_design({id,nodeId:root,widths:[390,768,1440]})`. Check `positionsChecked`, measured sizes and each issue. Use `get_screenshot({id,nodeId:root,previewWidth:390})` and repeat for the widest and weakest widths. Check fixed art at its intended size.
3. With image, gradient or shader backgrounds, add `sampleContrast:true` when available. Each entry in `contrast` estimates the 10th percentile of the sampled contrast under one text layer on a still frame. Check skipped layers and moving backgrounds by eye.
4. Read the layer and page names in the tree once more and fix any that do not describe their content.
5. Verify the exact words and language, visible hierarchy, line breaks, image crops, empty states, spacing and legibility. Correct clipping, overlaps, empty assets and accidental alignment errors. Recheck the same widths after each correction.

## Editing an existing design

| Need                                 | Tool                                         |
| ------------------------------------ | -------------------------------------------- |
| Change copy, or style                | `set_text_content`, `update_styles`          |
| Turn loose layers into a flowing one | `auto_layout` (wraps, converts, or `remove`) |
| Reorder, nest or take out            | `move_nodes`                                 |
| Repeat a linked card or change slots | `manage_components`                          |
| Make an independent copy             | `duplicate_nodes`                            |
| Put a picture in a shape             | `place_image` with `nodeId`                  |
| Name layers and pages                | `rename_document` with `layers`, `pages`     |
| Change movement                      | `set_motion`                                 |

Keep ids, names and everything the user did not mention. Do not rewrite a design to change one part.

## Hand over

Open the finished file again in the same desktop. Link `[Open design](pac-app:pac.paper?target=<docId>)`, with the link text in the user's language. Mention the key visual decision, any costs incurred and any unverified preview. For portable handoff use `get_jsx` or `get_svg` with `embedAssets:true` when supported. Keep the editable original available alongside a video or still export.
