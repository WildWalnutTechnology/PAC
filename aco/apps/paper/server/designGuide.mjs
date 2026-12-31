import { BUNDLED_FONTS } from './shared/fonts.mjs'
import { MOTION_PRESETS } from './shared/motion.mjs'
import { PAPER_SHADERS } from './shared/paperShaders.mjs'

const fonts = (kind) => BUNDLED_FONTS.filter((f) => f.kind === kind).map((f) => f.name).join(', ')
const motions = (kind) => MOTION_PRESETS.filter((m) => m.kind === kind).map((m) => m.id).join(', ')

/** 每次连接都会带上的简版说明。 */
export const INSTRUCTIONS = `PAC Design turns HTML and CSS into editable layers. Build named, nested Auto Layout frames by default. Consult get_design_guide for layout and example before drawing.

1. Open pac_desktop_open(appId="pac.paper"). For existing work, inspect get_selection, get_screenshot and get_jsx. Keep the user's words, assets, sizes, names and unaffected layers. For new work, create_document with a pageName and open the returned id as target. A connected editor supplies real layout measurements.
2. Decide what should catch the eye first. Pick type and colour from the subject. Make the visual specific to this brief, with a deliberate motion cue unless the user wants a still.
3. Plan the frame tree before write_html. Nest flex/grid at each meaningful level, e.g. page → section → list → row → text stack + button. Set data-name on every frame, icon and picture. Say what it is ("Recipient list"), in the language the user writes to you in, never a class name or "Container". Use gap, padding, Fill and Hug. Keep ordinary content in flow. Pin only artwork and true overlays to their nearest frame.
4. If a result has naming, rename those layers and pages at once with rename_document. Check layout.suggestions and get_tree_summary. Fix loose groups from the inside out with auto_layout. Use move_nodes with index for reordering, manage_components for repeats and set_text_content or update_styles for edits. Keep locks and unrelated layers intact. Re-read changed files.
5. Run review_design and inspect get_screenshot. Check responsive pages at phone, tablet and desktop widths. Correct clipped copy, alignment, low contrast and stray placeholders. Check the weakest width again. Report any missing live preview.
6. Open the result in pac.paper and link [Open design](pac-app:pac.paper?target=<docId>), with the link text in the user's language.`

const SECTIONS = {
  brief: `# From request to design
- Separate what is fixed from what is open. Fixed: every word of copy, sizes, brand colours, logo, language, sections, platform. Use fixed copy verbatim. Open: everything the user did not mention; decide it yourself and say so in one line at the end.
- "Make it look like this" (screenshot, URL, brand): restore first, improve second. Read off the grid, margins, type sizes and weights, corner radii, colours and shadows in numbers before writing HTML, build at the reference's own size, then compare your screenshot side by side and correct the largest difference first.
- Words like "premium", "playful" or "techy" are not a style. Turn them into decisions: premium = few elements, large margins, one serif, low-saturation ground; playful = big shapes, two saturated colours, bouncy scale entrances; technical = mono labels, hairlines, tight grid, one signal colour.
- Several options means different ideas (layout, type, colour and image all change), not three tints of one. Use duplicate_nodes only for size or state variants of an agreed design.
- For a change request keep ids, names and everything unrelated. Use update_styles, set_text_content, move_nodes or auto_layout, not a full rewrite.`,

  principles: `# Art direction
- Commit to one point of view. A timid average of styles is the main reason generated designs look cheap. Name a reference world first (Swiss poster, print magazine, scientific instrument, luxury packaging, terminal, botanical plate) and let it drive type, colour, texture and motion.
- One focal point per composition. Give it 50-70% of the area; everything else is small and quiet. Scale contrast between headline and body should be 6x or more on posters and heroes.
- Use space on purpose. Outer margins 5-8% of the width; let one side stay empty. Align everything to a few shared edges.
- Asymmetry reads as designed; centred-everything reads as a template. Bleed the visual off the edge, overlap type and image, hang small labels in the margins.
- Real copy only: specific, short, in the user's language. No lorem ipsum, no invented statistics, customer logos or testimonials presented as fact.
- Avoid the generated look: purple-to-blue gradient on white, three equal icon cards, emoji as icons, pill badge above every headline, glow on everything, the same radius everywhere, thin grey borders around every box.`,

  type: `# Typography
Bundled fonts (render everywhere, also in screenshots). Any other name depends on the viewer's device.
- Sans: ${fonts('sans')}
- Serif: ${fonts('serif')}
- Mono: ${fonts('mono')}
Chinese inside a serif headline falls back to Noto Serif SC, otherwise to the system sans / Noto Sans SC.
- Set lang on the outer frame to the language of the copy, e.g. <main lang="zh-CN">. Keep a source document's lang. For mixed scripts, mark language changes inline, e.g. <span lang="ja">東京</span>. The browser uses these tags to choose regional glyphs independently of the editor language.
- Two families at most: one with character for display, one neutral for text. Good pairs: Instrument Serif + Instrument Sans; Bricolage Grotesque + Geist; Fraunces + Manrope; Syne + Geist Mono; Cormorant Garamond + Noto Serif SC; Space Grotesk + JetBrains Mono.
- Display sizes: 96-220px on a 1440 frame, 64-110px on a 390 phone poster. line-height 0.9-1.05, letter-spacing -0.02em to -0.05em. Body 15-19px, line-height 1.45-1.6, max-width 60ch.
- Chinese display: line-height 1.1-1.25, letter-spacing 0 to 0.04em, weight 600-900 or a light Noto Serif SC. Never negative tracking below -0.02em.
- Emphasise one word with italic serif or the accent colour, not a second font size.
- Small labels: 11-13px, mono or caps with letter-spacing 0.06em. Use text-wrap: balance on headlines, font-variant-numeric: tabular-nums on figures.`,

  color: `# Colour and surface
- Pick a temperature, then tint every neutral with it. Never pure #000 on pure #fff: use e.g. #0c0b0a on #f4efe6, or #f2ede4 on #0d1210.
- 80% ground, 15% ink, 5% accent. The accent appears in two or three places only.
- Build gradients from neighbours in hue with a lightness change, 3+ stops, and interpolate in oklch: linear-gradient(in oklch, ...). Muddy middle = wrong space.
- Depth comes from layering: large soft radial light + sharp subject + fine grain. Add grain with a low-opacity <x-shader type="GrainGradient"> or PaperTexture layer and mix-blend-mode: soft-light / multiply.
- Shadows: stack 2-3, tinted with the ground colour, large blur, low alpha. One light direction.
- Text over imagery or shaders needs contrast 4.5:1. Put a gradient scrim or a calm area under it, not a grey box.`,

  shaders: `# Shaders (the official Paper shaders, live WebGL)
<x-shader type="Warp" colors="#0b0f14 #1f6f5c #f3c26b #f7efe2" speed="0.4" style="position:absolute;inset:0"></x-shader>
<x-shader preset="..."> starts from a named preset; override anything with attributes. type accepts the names below, parameters are plain attributes (distortion, swirl, softness, scale, rotation, shape...).
One shader per frame, as the hero or the ground. Always set your own colors from the palette: 3-5 colours, include the background colour so it melts into the page. speed 0.2-0.6 for grounds, up to 1 for a hero. Mask or clip it (border-radius, clip-path, mask-image) to make a shape, not only a full-bleed backdrop.
`,

  motion: `# Motion
Use one coherent entrance and, where it helps the subject, one subtle loop. Respect requests for a still and reduced-motion settings.
- data-motion="<preset> [duration] [delay]" on any element; comma-separate to combine: data-motion="rise 1s .3s, float 8s".
  Entrances: ${motions('enter')}. Loops: ${motions('loop')}. words / letters animate a headline word by word.
- Or plain CSS: @keyframes + animation: shine 6s ease-in-out infinite. Keyframes may use any animatable property: transform, translate, rotate, opacity, filter, clip-path, background-position, letter-spacing, stroke-dashoffset inside <svg>.
- Order: ground fades (1.2-1.8s) > hero > headline by words > supporting text > details. Delays 0.06-0.12s apart, all settled within 2.5s. Durations 0.8-1.4s with cubic-bezier(0.16, 1, 0.3, 1). Never linear for entrances.
- Loops: 6-20s, small amplitude (4-16px, 1-4deg), alternate direction, offset neighbours with negative delays so they drift out of phase.
- Write the settled state as the normal style. Screenshots, PNG and PDF show the settled state.
- If the new HTML has no animation, write_html adds motion by default. motion:"none" keeps only authored animations. To fill gaps later, use set_motion({id, nodeIds:[frame], mode:"auto"}). It preserves locked groups and existing animations. For one headline, set_motion({id, nodeIds:[headline], mode:"set", motions:["words 1s .2s"]}). Use mode:"clear" for a still subtree.`,

  images: `# Pictures
- A picture beats a shader when the subject is a real thing: food, people, places, products, materials, hand-made illustration. A shader or type wins for sound, data, time, software and mood. Never fake a photo with gradients, and never leave a grey box where one belongs.
- Sources in order: files the user gave, then a generated picture, then none (redesign so it is not missed). Do not hotlink web photos.
- Generate (spends the user's PAC Router credit, the user approves each call; one hero picture is usually enough):
  1. pac_media_generate(kind="image", prompt=..., aspect_ratio="4:3"). Pick the ratio closest to the slot: 1:1, 16:9, 9:16, 4:3, 3:4. reference_paths keeps a product, person or style consistent across pictures.
  2. pac_llm_status with the returned id until completed. Never submit again because it is slow.
  3. place_image(job=<id>) returns src: use <img src="api/assets/..." style="object-fit:cover"> or background-image:url(api/assets/...) in write_html. place_image(id, nodeId, job) fills an existing shape or frame.
  A file on this computer: place_image(path=...). Never paste base64 into HTML.
- When importing HTML with local pictures, first store each file with place_image({path}). Use the returned src in write_html({id, html, assets:{"assets/cover.png":src}}). Each key matches a relative image reference in the markup. Resolve missing keys before retrying.
- Prompt = subject + action, setting, composition (where the subject sits, where the empty area for the headline is), light, lens or medium, the design's palette in words, mood. End with "no text, no logo, no watermark, no border". Set type on the canvas, never inside the picture.
  Example: "Single ripe persimmon on a dark walnut table, subject in the lower right third, large empty shadow area upper left, low window light from the left, 85mm shallow depth of field, palette of burnt orange, umber and near-black, quiet still life, no text, no logo, no watermark."
- Make it belong to the page: take the ground and accent colours from the picture; crop hard (object-fit:cover plus object-position); bleed it off an edge or mask it with a shape (border-radius, clip-path, mask-image:linear-gradient(...)); unify with one tint layer (mix-blend-mode: multiply / soft-light). Loop: a slow @keyframes scale from 1 to 1.06 over 18s inside an overflow:hidden frame.
- Look at the picture before building on it. If hands, text or perspective are wrong, crop the fault away or change the prompt once; do not keep spending.
- The user can also press ⌘⇧I in PAC Design to generate or edit pictures by hand.`,

  ui: `# Product UI, dashboards and app screens
- Start from the job of the screen: one primary action, one thing the eye lands on first. Remove any panel you cannot give a reason for.
- Nest transparent layout frames freely. A frame groups things that change together and needs no visible box. Give a surface or border only to a separate object. Use 8–12px within groups, 20–32px between groups and 48–96px between sections.
- Type steps for UI: 12 / 13 / 15 / 20 / 28 / 40. Weight and colour carry hierarchy inside a row; use size only between levels. Numbers use tabular-nums and align right in tables.
- Three greys for text (primary, secondary, tertiary), tinted by the ground. One accent, used for the primary action, selection and live state. Status colours stay desaturated.
- Radius nests: inner radius = outer radius - padding. Controls 32-40px tall on desktop, at least 44px on touch. Borders: 1px at 6-10% ink, or a shadow, not both.
- Dark UI: ground #0d0e10 to #16171a, surfaces get lighter as they rise, text #ededea at most, shadows replaced by a 1px inset highlight.
- Realistic content: plausible names, uneven numbers, one long title that wraps, one empty or in-progress state. Charts are inline <svg> with real-looking variation, labelled directly.
- Phone screens: status bar, safe areas (59 top, 34 bottom), thumb-reachable primary action, one column.
- Motion stays functional: rows rise 8px with 40ms steps, a chart line draws, a live dot breathes.`,

  layout: `# Canvas and layout
- Sketch the layer tree in reading order. Give each screen one named root. Nest named Auto Layout frames for every group that moves, resizes or repeats together. For example, a settings page stacks sections, a section stacks rows, a row holds a label stack and a switch, and the label stack holds a title and description. A single text run or icon can stay a leaf.
- In write_html use data-name and display:flex on each stack (flex-direction:column), row, toolbar and control. Use display:grid for shared columns. The parent owns gap, padding and alignment. Put backgrounds on their frames. Keep children in flow at each level, including inside a fixed poster or viewport. See get_design_guide(topic="example") for working markup.
- People navigate the file by its layer and page names. Name each page for its content ("Sidebar redesign", "Full window"), each artboard for its screen or state, and each frame for its role ("Title bar", "Scheduled tasks", "Save button"). Number repeats by content, such as "Task · Weekly summary". Write every name in the language the user writes to you in: English for an English user, Chinese for a Chinese user. The language of an example here never decides it. Text layers take their own words. write_html returns naming for anything left out. Fix it with rename_document({id, layers:{nodeId:name}, pages:{pageId:name}}).
- Give the root a width. Use box-sizing:border-box with padding. Let inner sections stretch, copy use flex:1 and min-width:0, and buttons hug their contents with flex:none and padding. Let height follow content except for fixed media or a viewport. Check long titles, empty states and partial rows.
- For existing work, read get_tree_summary first. Wrap related siblings with auto_layout({id,nodeIds:[title,description],name:"Copy",direction:"column",gap:4,height:"hug"}). Use its frameId alongside the action in the next row, then group rows in their section. Infer a free frame with auto_layout({id,nodeIds:[frame]}). Change only requested settings on existing flex or grid frames.
- Reserve absolute positioning for genuine overlap, such as a photo caption or pinned badge. Anchor it to the closest frame. To anchor a badge, position it first with move_nodes({id,nodeIds:[badge],parentId:card,x:240,y:12}). Then call patch_node({id,nodeId:badge,patch:{constraintsX:"right",constraintsY:"top"}}). This preserves its current right and top insets as the card reflows. Use "stretch" to keep both margins on an axis. Inspect get_node_info bounds with the file open, then review_design at multiple widths.
- Variable-width tags can wrap. Extra space above a heading or below a section can belong to an individual child. To adjust it use auto_layout({id, nodeIds:[frame], items:[{nodeId:heading, margin:[16,0,4,0], alignSelf:"center"}]}). Use margin:0 to reset all sides.
- Wrap a card row with auto_layout({id, nodeIds:[frame], direction:"row", width:720, height:"hug", padding:[24,32,24,32], gap:16, wrap:true, wrapGap:28, alignContent:"start", items:[{nodeId:card, width:280, height:"hug", shrink:false}]}) where card is a layout frame. Padding runs clockwise from top. wrapGap:null follows gap. Use gapToken instead of gap to link a spacing variable.
- For equal columns use auto_layout({id, nodeIds:[frame], grid:{columns:"repeat(auto-fit, minmax(min(100%, 290px), 1fr))", columnGap:20, rowGap:32}, items:[{nodeId:card, width:"fill", minWidth:0}]}). Use grid:{columns:3} for exactly three tracks. Place items with colSpan, rowSpan, column, row, justifySelf and alignSelf. Reset a line with null.
- Size axes independently. A number sets pixels, "fixed" freezes a rendered axis, "fill" takes space in a parent flow and "hug" fits text or a layout container. minWidth, maxWidth, minHeight, maxHeight accept px or null to clear. Avoid making a parent hug an axis that all its children fill.
- move_nodes with index changes order. Explicit x or y lifts an item out of flow. auto_layout({id, nodeIds:[frame], remove:true}) uses the open window to freeze current positions. patch_node({id, nodeId:frame, scale:1.5, patch:{}}) scales artwork including spacing and type.
- Use get_tree_summary({id, measure:true}) for the measured tree. When get_node_info returns layoutSource=browser, use bounds for reflow (parent-relative before rotation) and worldBounds for visible extents on the canvas. Stored coordinates and estimated SVG bounds can differ from the rendered page.`,

  components: `# Reuse and variation
- Mark a frame with manage_components({id, action:"create", nodeId:card}). Name child layers uniquely. Use the returned layer ids for overrides.
- Make a copy with manage_components({id, action:"instantiate", nodeId:card, parentId:list, overrides:[{layerId:title, text:"Spring harvest"}, {layerId:icon, slotId:leafMark}]}). leafMark is a second main component. A child frame or nested instance acts as the slot and keeps its box.
- Use action:"override" on the instance for text, text color, shape fill, visibility or a slot. Pass slotId:null to restore original contents, or only layerId to reset one layer. A master swap preserves overrides when kind and name are unique along both paths. Use reset for all overrides and detach for a standalone copy.
- Do not point a slot back to its parent. Edit the main component for shared geometry. Duplicate ordinary layers with duplicate_nodes when future edits should stay separate.`,

  review: `# Verify the actual design
- Check layout.suggestions from write_html and each original artboard in review_design. Inspect flagged ids in get_tree_summary. A frame with all children absolute has no working flow. Repair ordinary content inside out, preserve deliberate overlays, and check the same tree and widths again. Empty wrappers do not improve a layout.
- For a page, review_design({id, nodeId:root, widths:[390,768,1440]}) checks the original and each width without saving a resize. Look at positionsChecked and each result. Inspect get_screenshot({id, nodeId:root, previewWidth:390}) and repeat at the widest and weakest widths.
- For text over pictures, gradients or shaders, use review_design({id, nodeId:root, sampleContrast:true}). Only entries in contrast were sampled. Each ratio is the tenth percentile under the solid-colour glyphs in a still. Check the moving background too. Inspect unsampled or stylised lettering by eye.
- For a fixed poster, check its intended size. At thumbnail scale there should be one dominant idea. At reading size check exact copy, Chinese line breaks, image quality, ragged edges and visual rhythm. Use motion replay to check the entrance separately from the settled screenshot.
- A measured pass can still look wrong. Repair the specific layers, repeat the same measurements and compare screenshots. When no window responds, open the design and retry. Disclose any measurements you could not make.
- For handoff, get_jsx or get_svg with embedAssets:true embeds stored pictures. A connected editor can freeze shader frames in SVG. Use the video exporter for moving output. Exports are separate from the editable source.`,

  studies: `# Editable examples
- On a fresh page use write_html({id, template:"brew"}) to study a Chinese, responsive product grid, or template:"fold" for an editorial landing page. Study template:"ridge" for a landscape poster and template:"luna" for a mobile screen.
- Inspect the layer tree, spacing, typography and motion. Rebuild the hierarchy for the user's subject. Do not ship sample copy as real content.
- Inline a self-contained SVG. Use <svg data-editable="true" viewBox="0 0 24 24"> for native paths. Simple geometry, curves and multi-stroke icons become vectors. Keep complex fills, masks and text together as an image when a split would change their appearance.`,

  example: `# Nested Auto Layout example
This sample is in English. Write the copy, lang and data-name values in your user's language.
The page stacks a header and a programme. Each screening owns a flexible copy stack and a button that hugs its label and icon. Let the copy wrap at 390px. Add another screening as a sibling within the programme.
<style>
  .stack{display:flex;flex-direction:column;gap:6px}
  .plan{box-sizing:border-box;width:640px;padding:28px;gap:24px;background:#faf8f2;color:#202620;font:15px/1.5 "Instrument Sans"}
  .row{display:flex;align-items:center;gap:16px}
  .copy{flex:1;min-width:0}
  .kicker{color:#9b3b22;font:13px/1.4 "Geist Mono"}
  .slot{border-top:1px solid #ccd0c5;padding:18px 0}
  .title{font:700 22px/1.3 "Newsreader"}
  .note{font-size:13px;color:#555e54}
  .action{flex:none;display:flex;align-items:center;gap:10px;padding:11px 16px;border-radius:8px;background:#204e40;color:white}
</style>
<main class="plan stack" id="programme" lang="en" data-name="Weekend screenings">
  <header class="stack" data-name="Venue and theme" data-motion="rise .6s">
    <span class="kicker">RIVER CINEMA / 06</span>
    <h1 style="margin:0;font:700 36px/1.25 'Newsreader'">The Weekend Screening Room</h1>
  </header>
  <section class="stack" data-name="This week">
    <article class="slot row" data-name="Saturday evening" data-motion="rise .6s .1s">
      <div class="copy stack" data-name="Film details">
        <span class="title">A Walk Along the River</span>
        <span class="note" id="details">Saturday 7:30 pm · Screen 2 · 98 min</span>
      </div>
      <button class="action" data-name="Choose seats">
        <span>Choose seats</span>
        <svg data-name="Arrow" width="16" height="16" viewBox="0 0 16 16"><path d="M2 8h12m-5-5 5 5-5 5" fill="none" stroke="white" stroke-width="1.6"/></svg>
      </button>
    </article>
  </section>
</main>`,
}

export function designGuide(topic) {
  const shaders = `${SECTIONS.shaders}${PAPER_SHADERS.map((s) => `- ${s.component} (${s.category}${s.image === 'required' ? ', needs image="api/assets/..."' : ''}): ${s.params.filter((p) => !/^(scale|rotation|offset|origin|world|speed|frame)/.test(p.key)).map((p) => p.key).join(', ')}${s.options.length ? `; ${s.options.filter((o) => o.key !== 'fit').map((o) => `${o.key}=${o.values.join('|')}`).join('; ')}` : ''}${s.presets.length > 1 ? `. Presets: ${s.presets.slice(1).map((p) => p.name).join(', ')}` : ''}`).join('\n')}`
  const all = { ...SECTIONS, shaders }
  if (topic) return all[topic] ?? `Topics: ${Object.keys(all).join(', ')}`
  return Object.values(all).join('\n\n')
}
export const GUIDE_TOPICS = Object.keys(SECTIONS)
