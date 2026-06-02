import { useEffect, useRef } from "react";

/** Auto-fit the text in `text` into the referenced element by
 *  reducing font-size until `scrollWidth <= clientWidth`. We measure
 *  scrollWidth because with `word-break: normal` a too-long word
 *  overflows its box rather than breaking — that's exactly what we
 *  want to detect.
 *
 *  Runs on mount, when `text` changes, and whenever the element
 *  resizes (ResizeObserver) so a window-width change keeps the fit. */
export function useAutoFitFont<T extends HTMLElement>(
  text: string,
  opts: { min?: number } = {},
): React.RefObject<T> {
  const ref = useRef<T>(null);
  const min = opts.min ?? 9; // px

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let cancelled = false;

    function fit() {
      if (cancelled || !el) return;
      // Reset to inherited size so a *shrunk* layout doesn't permanently
      // stay shrunk when the cell later gets wider.
      el.style.fontSize = "";
      const base = parseFloat(getComputedStyle(el).fontSize);
      let size = base;
      // The single-word case is the one that overflows; multi-word tiles
      // wrap at spaces and don't trip this.
      while (el.scrollWidth > el.clientWidth + 0.5 && size > min) {
        size -= 1;
        el.style.fontSize = `${size}px`;
      }
    }

    fit();
    const obs = new ResizeObserver(fit);
    obs.observe(el);
    return () => {
      cancelled = true;
      obs.disconnect();
    };
  }, [text, min]);

  return ref;
}
