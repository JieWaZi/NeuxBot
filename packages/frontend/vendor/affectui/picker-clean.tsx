// affectUI Combobox Clean / Model Picker Clean. Keep selection and focus in the host.
const fold = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** The typed text, marked where it matches */
export function Highlight({ text, query }: { text: string; query: string }) {
  const hay = fold(text);
  const needle = fold(query);
  // Marked only where the folded text still lines up with the original, letter for letter
  const i = needle && hay.length === text.length ? hay.indexOf(needle) : -1;
  if (i < 0) return <>{text}</>;
  // Keep a single text node for the label, including when the match is only a prefix.
  return (
    <span
      ref={(node) => {
        const view = node?.ownerDocument.defaultView;
        const textNode = node?.firstChild;
        if (!view?.CSS?.highlights || !view.Highlight || !textNode) return;
        const registry = view.CSS.highlights;
        const key = "aui-picker-match";
        const matches = registry.get(key) ?? new view.Highlight();
        const range = node.ownerDocument.createRange();
        range.setStart(textNode, i);
        range.setEnd(textNode, i + needle.length);
        matches.add(range);
        if (!registry.has(key)) registry.set(key, matches);
        return () => {
          matches.delete(range);
          if (!matches.size && registry.get(key) === matches)
            registry.delete(key);
        };
      }}
    >
      {text}
    </span>
  );
}

/** Measure the natural content, leaving fixed-height panels and viewport limits to the host. */
export function sizePickerList(inner: HTMLDivElement | null) {
  const list = inner?.parentElement;
  if (!list || !inner || typeof ResizeObserver === "undefined") return;
  const set = () => {
    const style = getComputedStyle(list);
    const limit = parseFloat(style.maxHeight);
    if (!Number.isFinite(limit)) return;
    const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    list.style.height = `${Math.min(inner.offsetHeight + pad, limit)}px`;
  };
  set();
  const ro = new ResizeObserver(set);
  ro.observe(inner);
  return () => {
    ro.disconnect();
    list.style.removeProperty("height");
  };
}
