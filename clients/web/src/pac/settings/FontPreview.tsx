import { useState, type ComponentType } from "react";
import { observeIntersection } from "~/lib/observeIntersection";
import { isPacProduct } from "../product";

// Plain sample characters let the font render without constructing skill and
// attachment chips during the editor's first React commit.
export const PAC_FONT_SAMPLE = isPacProduct()
  ? "Aa Bb Cc Dd Ee Ff Gg · Il1 0Oo · 0123456789 · # @ & %"
  : null;

/** Leave controls and search anchors live. Only the interactive examples wait
 * until the row approaches the scrollport, then keep edits until the page closes. */
export function pacFontPreview<Props extends object>(
  Preview: ComponentType<Props>,
  height: number,
) {
  function NearbyPreview(props: Props) {
    const [mounted, setMounted] = useState(typeof IntersectionObserver === "undefined");
    if (mounted) return <Preview {...props} />;
    return (
      <div
        aria-hidden
        className="mt-1 mb-2"
        style={{ height }}
        ref={(element) => {
          if (!element) return;
          return observeIntersection(
            element,
            (entry) => {
              if (entry.isIntersecting) setMounted(true);
            },
            { root: element.closest("[data-pac-settings-body]"), rootMargin: "300px 0px" },
          );
        }}
      />
    );
  }
  return isPacProduct() ? NearbyPreview : Preview;
}
