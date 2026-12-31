//! Keep translated tabs reachable when their combined width exceeds the window.
use super::{Color32, Rect, Tokens, Ui, edge_cue, pos2, tab_label, theme};
use crate::pac_label;

pub(super) fn tabs(ui: &mut Ui, row: Rect, tabs: &[(&str, bool)], active: &str, t: &Tokens) -> f32 {
    let id = ui.make_persistent_id("pac_tab_offset");
    let mut width = 0.0;
    let mut widest = 0.0_f32;
    let mut selected = 0.0..0.0;
    ui.fonts_mut(|f| {
        for &(name, _) in tabs {
            let label = pac_label(tab_label(name));
            let w = f.layout_no_wrap(label.to_owned(), theme::font(13.0), t.text).size().x + 20.0;
            widest = widest.max(w);
            if name == active {
                selected = width..width + w;
            }
            width += w;
        }
    });
    if width <= row.width() {
        ui.ctx().data_mut(|d| d.remove::<(f32, String, f32)>(id));
        return row.left();
    }
    let edge = 18.0;
    let view = row.shrink2(egui::vec2(edge, 0.0));
    let limit = width - view.width();
    let (mut offset, previous, last_width) =
        ui.ctx().data(|d| d.get_temp::<(f32, String, f32)>(id)).unwrap_or_default();
    if previous != active || last_width != view.width() {
        offset = offset.max(selected.end - view.width()).min(selected.start);
    }
    // Adjacent positions overlap by at least the widest tab, so every tab
    // has a position in which it fits completely.
    let step = (view.width() - widest).clamp(24.0, 220.0);
    offset = offset.clamp(0.0, limit);
    // edge_cue uses the current scope and the arrow glyph as its identifier.
    // Keep the tab row separate from the command gallery under it.
    let start = offset;
    let mut controls = ui.new_child(egui::UiBuilder::new().id_salt("pac_tab_scroll").max_rect(row));
    let left = Rect::from_min_max(row.min, view.left_bottom());
    let right = Rect::from_min_max(view.right_top(), row.max);
    if offset > 1.0 && edge_cue(&mut controls, left, "‹", pac_label("Scroll ribbon left"), t) {
        offset -= step;
    }
    if limit - offset > 1.0 && edge_cue(&mut controls, right, "›", pac_label("Scroll ribbon right"), t) {
        offset += step;
    }
    if ui.rect_contains_pointer(view) {
        offset -= ui.input(|i| i.smooth_scroll_delta.x + i.smooth_scroll_delta.y);
    }
    offset = offset.clamp(0.0, limit);
    if offset != start {
        ui.ctx().request_repaint();
    }
    ui.ctx().data_mut(|d| d.insert_temp(id, (offset, active.to_owned(), view.width())));
    ui.set_clip_rect(ui.clip_rect().intersect(view));
    view.left() - offset
}

// Tiny gallery tiles have fixed widths. Keep the full name in the hover text.
pub(super) fn caption(p: &egui::Painter, r: Rect, label: &str, y: f32, ink: Color32) {
    let mut job = egui::text::LayoutJob::simple_singleline(pac_label(label).to_owned(), theme::font(10.0), ink);
    job.wrap = egui::text::TextWrapping::truncate_at_width((r.width() - 2.0).max(1.0));
    let galley = p.layout_job(job);
    let center = pos2(r.center().x, r.bottom() - y);
    p.with_clip_rect(r).galley(center - galley.size() / 2.0, galley, ink);
}

pub(super) fn action(kind: &str) -> String {
    if deckcraft_render::pac_ui::LABELS.get().is_none() {
        return kind.to_owned();
    }
    let mut title = kind.to_owned();
    if let Some(first) = title.get_mut(..1) {
        first.make_ascii_uppercase();
    }
    let name = match kind {
        "back" => "Go back",
        "forward" => "Go forward",
        _ => title.as_str(),
    };
    pac_label(name).to_owned()
}
