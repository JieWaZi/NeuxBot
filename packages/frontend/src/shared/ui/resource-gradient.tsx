import { useContext, useRef } from "react";
import { FoldedGradient } from "#affectui/folded-gradient";
import { useReducedMotionPreference } from "@/shared/hooks/use-reduced-motion-preference";
import { useContentVisibility } from "@/shared/lib/content-presentation";
import { ContentVisibility } from "@/shared/lib/content-visibility";

const gradients = ["iris", "lagoon", "apricot"] as const;

// 沿用试用卡的名称哈希，切换主题、刷新或重新进入详情时保持同一款背景。
function hashTitle(title: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < title.length; index += 1) {
    hash ^= title.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export function ResourceGradient({ seed }: { seed: string }) {
  const host = useRef<HTMLDivElement>(null);
  const shown = useContext(ContentVisibility);
  const reduced = useReducedMotionPreference(shown);
  const active = useContentVisibility(host, shown && !reduced, "viewport");
  const variant = gradients[hashTitle(seed) % gradients.length] ?? gradients[0];

  return (
    <div ref={host} className="catalog-try-gradient">
      <FoldedGradient variant={variant} active={active} />
    </div>
  );
}
