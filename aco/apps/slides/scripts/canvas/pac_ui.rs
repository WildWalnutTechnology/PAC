//! PAC Slides uses English command IDs and localizes display text and new template content.
use std::collections::HashMap;
use std::sync::OnceLock;

pub static LABELS: OnceLock<HashMap<String, String>> = OnceLock::new();

pub fn text(s: &str) -> &str {
    LABELS.get().and_then(|labels| labels.get(s)).map(String::as_str).unwrap_or(s)
}

// Some starter headings are also commands. "Look up" in the talk on light
// pollution means looking at the sky, not looking up a word in a dictionary.
pub fn heading(line: &str) -> &str {
    if let Some(labels) = LABELS.get()
        && let Some(value) = labels.get(&format!("starter:{line}"))
    {
        return value;
    }
    text(line)
}

// Only for built-in templates and sample slides. Tabs encode list depth.
pub fn seed(value: &str) -> String {
    value
        .split('\n')
        .map(|line| {
            let body = line.trim_start_matches('\t');
            let indent = &line[..line.len() - body.len()];
            format!("{indent}{}", heading(body))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

// Substitute once. User filenames and text may themselves contain braces or other slots.
pub fn format<const N: usize>(key: &str, args: [String; N]) -> String {
    let mut out = String::new();
    let mut rest = text(key);
    while let Some((before, tail)) = rest.split_once('{') {
        out.push_str(before);
        if let Some((slot, after)) = tail.split_once('}')
            && let Some(value) = slot.parse::<usize>().ok().and_then(|n| args.get(n))
        {
            out.push_str(value);
            rest = after;
        } else {
            out.push('{');
            rest = tail;
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn fields_can_change_order_without_rewriting_user_data() {
        assert_eq!(super::format("{1}: {0}", ["Saved".into(), "Home {0}.pptx".into()]), "Home {0}.pptx: Saved");
        assert_eq!(super::text("Incoming title"), "Incoming title");
        assert_eq!(super::seed("One\n\tTwo\n\t\tThree"), "One\n\tTwo\n\t\tThree");
    }
}
