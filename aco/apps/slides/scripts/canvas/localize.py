"""Apply the PAC UI overlay only to the pinned, disposable DeckCraft source tree."""
import json
import re
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
LOCALES = ("de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh")


def read_json(path):
    return json.loads((HERE / path).read_text(encoding="utf-8"))


def quoted(value):
    return json.dumps(value, ensure_ascii=False)


def replace(source, before, after, count=1):
    if source.count(before) != count:
        raise ValueError(f"Unexpected DeckCraft source for {before!r}")
    return source.replace(before, after)


def update(path, before, after):
    path.write_text(replace(path.read_text(), before, after))


def apply_sites(ui, sites):
    # Locale bindings are allowlisted by file and source line. No replacement of
    # identifiers, typed text, JSON command parameters or slide contents.
    for name, targets in sites.items():
        file = ui / name
        lines = file.read_text().splitlines(keepends=True)
        for line, *labels in targets:
            src = lines[line - 1]
            for label in labels:
                literal = quoted(label)
                src = replace(src, literal, f"crate::pac_label({literal})", 2 if (name, line, label) in {
                    ("backstage/info.rs", 226, "Credits"), ("ribbon/home.rs", 401, "Shapes")
                } else 1)
            lines[line - 1] = src
        file.write_text("".join(lines))
    for name, targets in read_json("expressions.json").items():
        file = ui / name
        source = file.read_text()
        for before, after, count in targets:
            source = replace(source, before, after, count)
        file.write_text(source)


def compact(label):
    return " ".join(label.split())


def required_labels(sites):
    labels = {label for file in sites.values() for _, *row in file for label in row}
    # Dynamic calls using variables keep their source identifiers. Validate
    # literal format strings and sample paragraphs before invoking Rust.
    literal = re.compile(r'pac_(?:label|format)\(("(?:[^"\\]|\\.)*")')
    for targets in read_json("expressions.json").values():
        for _, after, _ in targets:
            labels.update(json.loads(s) for s in literal.findall(after))
    for _, *row in read_json("sample.json"):
        labels.update(line.lstrip("\t") for value in row for line in value.splitlines() if line.strip())
    labels.update(read_json("presenter.json"))
    labels.update((
        "starter:Look up", "starter:Done", "starter:Next", "starter:After",
        "Title Slide", "Title and Content", "Section Header", "Two Content", "Comparison",
        "Title Only", "Blank", "Content with Caption", "Picture with Caption",
        "Title and Vertical Text", "Vertical Title and Text", "Presentation{0}",
        "Click to edit Master title style", "Click to edit Master text styles",
        "A browser with WebGPU or WebGL2 is required.", "— Edited", "Go back", "Go forward",
        "Click to add title", "Click to add subtitle", "Click to add text", "Click icon to add chart",
        "Click icon to add table", "Click icon to add SmartArt graphic", "Click icon to add media",
        "Click icon to add picture", "Date", "Footer", "Header",
    ))
    return labels


def install_languages(ui, sites):
    # Store only the chosen language in memory. The English keys are the
    # upstream literals. Keep any button padding outside the translation.
    labels = required_labels(sites)
    cases = []
    chars = set()
    reference = None
    for locale in LOCALES:
        data = read_json(f"locales/{locale}.json")
        if reference is None:
            reference = set(data)
        if set(data) != reference:
            raise ValueError(f"Locale keys differ for {locale}: {set(data) ^ reference}")
        for key, text in data.items():
            if (not text.strip() or len(text.splitlines()) != 1
                    or re.search(r"[{}]", re.sub(r"{[0-9]+}", "", text))
                    or sorted(re.findall(r"{[0-9]+}", key)) != sorted(re.findall(r"{[0-9]+}", text))):
                raise ValueError(f"Invalid translation {locale}: {key} -> {text}")
            chars.update(text)
        for label in labels:
            key = compact(label)
            if key not in data:
                raise ValueError(f"Missing label in {locale}: {key}")
            if key != label:
                data[label] = label[:len(label) - len(label.lstrip())] + data[key] + label[len(label.rstrip()):]
        (ui / f"pac_{locale}.json").write_text(quoted(data))
        cases.append(f'        "{locale}" => include_str!("pac_{locale}.json"),')
    with (ui / "lib.rs").open("a") as lib:
        lib.write("""
pub use deckcraft_render::pac_ui::{text as pac_label, format as pac_format};

pub fn install_pac_locale(locale: &str) {
    let json = match locale {
""" + "\n".join(cases) + """
        _ => return,
    };
    if let Ok(labels) = serde_json::from_str(json) {
        let _ = deckcraft_render::pac_ui::LABELS.set(labels);
    }
}
""")
    return chars


def prepare_font(ui, fonts, chars):
    from fontTools import subset
    from fontTools.ttLib import TTFont
    # The web build includes Japanese. Add the Korean face and just the
    # additional UI glyphs from the native build's Simplified Chinese face.
    missing = {ord(c) for c in chars if ord(c) >= 0x2E80}
    for file in ("biz-ud-pgothic/BIZUDPGothic-Regular.ttf", "nanum-gothic/NanumGothic-Regular.ttf"):
        with TTFont(fonts / file) as face:
            missing.difference_update(face.getBestCmap())
    with TTFont(fonts / "lxgw-wenkai-lite/LXGWWenKaiLite-Regular.ttf") as face:
        unknown = missing.difference(face.getBestCmap())
        if unknown:
            raise ValueError(f"Uncovered glyphs: {''.join(map(chr, sorted(unknown)))}")
        pick = subset.Subsetter()
        pick.populate(unicodes=missing)
        pick.subset(face)
        face.recalcTimestamp = False
        face.save(ui / "pac-ui.ttf")
    update(ui / "theme.rs", "    let regular: Vec<String> = names.iter()", """
    let fallback = "PAC UI".to_owned();
    defs.font_data.insert(fallback.clone(), std::sync::Arc::new(FontData::from_static(include_bytes!("pac-ui.ttf"))));
    names.push(("PAC UI", "Regular", fallback));
    let regular: Vec<String> = names.iter()""")


def localize_starters(engine):
    # Keep template lookup, theme names and all programmatic IDs stable.
    templates = engine / "templates.rs"
    update(templates, "let hit = |text: &str| text.to_lowercase().contains(&q);",
           "let hit = |name: &str| name.to_lowercase().contains(&q) || deckcraft_render::pac_ui::heading(name).to_lowercase().contains(&q);")
    update(templates, "let mut body = TextBody::from_text(text);",
           "let mut body = TextBody::from_text(&deckcraft_render::pac_ui::seed(text));")
    # Give new documents localized default layouts and master placeholders.
    # This happens once at creation. It never runs when existing PPTX content
    # or a named layout is opened, copied, renamed, rendered or saved.
    update(engine / "lib.rs", 'format!("Presentation{}", self.untitled)',
           'deckcraft_render::pac_ui::format("Presentation{0}", [self.untitled.to_string()])')
    update(engine / "cmd/file.rs", "    let title = s.next_untitled();", """
    let mut doc = doc;
    if deckcraft_render::pac_ui::LABELS.get().is_some() {
        use deckcraft_render::pac_ui::text;
        for master in &mut doc.masters {
            let master = std::sync::Arc::make_mut(master);
            for layout in &mut master.layouts {
                layout.name = text(&layout.name).to_owned();
            }
            for shape in &mut master.shapes {
                let Some(body) = shape.text.as_mut() else { continue };
                for run in body.paragraphs.iter_mut().flat_map(|p| &mut p.runs) {
                    if matches!(run.text.as_str(), "Click to edit Master title style" | "Click to edit Master text styles") {
                        run.text = text(&run.text).to_owned();
                    }
                }
            }
        }
    }
    let title = s.next_untitled();""")
    # Only the upstream example has literal content inside command arguments.
    # Use explicit literal sites so documents opened by the user are untouched.
    sample = engine / "sample.rs"
    source = sample.read_text()
    lines = source.splitlines(keepends=True)
    for line, *labels in read_json("sample.json"):
        for label in set(labels):
            lit = quoted(label)
            count = 2 if label == "Manual, on a bright star" else 1
            lines[line - 1] = replace(lines[line - 1], lit, f"deckcraft_render::pac_ui::seed({lit})", count)
    sample.write_text("".join(lines))


def localize(root, fonts):
    ui = root / "crates/ui-egui/src"
    render = root / "crates/render/src"
    sites = read_json("sites.json")
    apply_sites(ui, sites)
    presenter = root / "apps/deckcraft-web/src/presenter.rs"
    web = presenter.read_text()
    for label, count in read_json("presenter.json").items():
        literal = quoted(label)
        web = replace(web, literal, f"deckcraft_ui_egui::pac_label({literal})", count)
    presenter.write_text(web)
    localize_starters(root / "crates/engine/src")
    shutil.copyfile(HERE / "pac_ribbon.rs", ui / "ribbon/pac.rs")
    chars = install_languages(ui, sites)
    prepare_font(ui, fonts / "fonts", chars)
    update(root / "crates/fonts/build.rs", '("BIZ UDPGothic", "Regular") | ("Inter",', '("BIZ UDPGothic", "Regular") | ("NanumGothic", "Regular") | ("Inter",')
    update(root / "apps/deckcraft-web/src/web.rs", "pub fn start() {", """pub fn start() {
    deckcraft_ui_egui::install_pac_locale(query_param("pac_lang").as_deref().unwrap_or("en"));""")
    update(root / "apps/deckcraft-web/src/web.rs",
           'Err(e) => el.set_inner_html(&format!("<p>DeckCraft failed to start: {e:?}</p><p>A browser with WebGPU or WebGL2 is required.</p>")),',
           'Err(_) => el.set_text_content(Some(deckcraft_ui_egui::pac_label("A browser with WebGPU or WebGL2 is required."))),')
    shutil.copyfile(HERE / "pac_ui.rs", render / "pac_ui.rs")
    with (render / "lib.rs").open("a") as lib:
        lib.write("\npub mod pac_ui;\n")
    # The view checks for custom prompts before asking for the default hint.
    update(render / "text_draw.rs", "let txt = kind.prompt();", "let txt = crate::pac_ui::text(kind.prompt());")


if __name__ == "__main__":
    localize(Path(sys.argv[1]), Path(sys.argv[2]))
