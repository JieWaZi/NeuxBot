import { isElementInViewport, isElementVisible } from "./element-visibility";
import { useEffect, useState, type RefObject } from "react";

type PresentationObserver = {
  root: HTMLElement;
  selector?: string;
  onVisible?: (element: HTMLElement) => void;
  onChange?: () => void;
};

type PresentationSubscription = { root: HTMLElement; update: () => void };

/** 常用的属性存在选择器只依赖候选节点与其祖先。 */
function attributeSelection(selector: string) {
  const attributes = new Set<string>();
  const markers = new Set<string>();
  for (const alternative of selector.split(",")) {
    const compounds = alternative.trim().split(/\s+/);
    let marker: string | undefined;
    for (const compound of compounds) {
      if (!/^(?:\[[a-z][\w-]*\])+$/i.test(compound)) return;
      const names = Array.from(
        compound.matchAll(/\[([a-z][\w-]*)\]/gi),
        (match) => match[1]?.toLowerCase() ?? "",
      );
      for (const name of names) attributes.add(name);
      marker = names[0];
    }
    if (marker) markers.add(`[${marker}]`);
  }
  return { attributes, candidates: [...markers].join(",") };
}

// 环境事件共用监听，DOM 变化由各内容区域负责。
const observers = new Set<PresentationSubscription>();
const pending = new Set<PresentationSubscription>();
let disconnect: (() => void) | undefined;
let frame: number | undefined;

function refresh() {
  for (const observer of [...observers]) observer.update();
}

function schedule(observer: PresentationSubscription) {
  if (!observers.has(observer)) return;
  pending.add(observer);
  if (frame !== undefined) return;
  frame = requestAnimationFrame(() => {
    frame = undefined;
    const updates = [...pending];
    pending.clear();
    for (const update of updates) update.update();
  });
}

function connect() {
  const scheduleAffected = ({ target }: Event) => {
    for (const observer of observers) {
      if (
        !(target instanceof Node) ||
        observer.root.contains(target) ||
        target.contains(observer.root)
      )
        schedule(observer);
    }
  };
  window.addEventListener("focus", refresh);
  window.addEventListener("blur", refresh);
  document.addEventListener("visibilitychange", refresh);
  document.addEventListener("scroll", scheduleAffected, true);
  window.addEventListener("resize", scheduleAffected);
  document.addEventListener("transitionend", scheduleAffected, true);
  document.addEventListener("animationend", scheduleAffected, true);
  disconnect = () => {
    window.removeEventListener("focus", refresh);
    window.removeEventListener("blur", refresh);
    document.removeEventListener("visibilitychange", refresh);
    document.removeEventListener("scroll", scheduleAffected, true);
    window.removeEventListener("resize", scheduleAffected);
    document.removeEventListener("transitionend", scheduleAffected, true);
    document.removeEventListener("animationend", scheduleAffected, true);
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
}

/** 内容进入真实前台视区的统一观察；延迟渲染、祖先折叠、滚动和回焦共用相同资格。 */
export function observeContentPresentation({
  root,
  selector,
  onVisible,
  onChange,
}: PresentationObserver): () => void {
  let alive = true;
  let targetsChanged = true;
  let ancestors: HTMLElement[] | undefined;
  const attributeFilter = selector ? attributeSelection(selector) : undefined;
  const changedBranches = new Set<Element>();
  const targets = new Set<HTMLElement>();
  const targetBranches = new WeakSet<Element>();
  const intersecting = new Set<HTMLElement>();
  const visible = new Set<HTMLElement>();
  const subscription = { root, update };
  const mutation = new MutationObserver((records) => {
    if (applyMutations(records)) schedule(subscription);
  });
  const intersection =
    typeof IntersectionObserver === "undefined"
      ? undefined
      : new IntersectionObserver(
          (entries) => {
            if (!alive) return;
            for (const entry of entries) {
              const element = entry.target;
              if (!(element instanceof HTMLElement) || !targets.has(element))
                continue;
              if (
                entry.isIntersecting &&
                entry.intersectionRect.width > 0 &&
                entry.intersectionRect.height > 0
              ) {
                intersecting.add(element);
              } else {
                intersecting.delete(element);
                visible.delete(element);
              }
            }
            update();
          },
          // 使用视口根纳入外层裁剪，区分贴边与有面积的交集。
          { threshold: [0, Number.EPSILON] },
        );
  const resize =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(() => schedule(subscription));
  resize?.observe(root);

  function applyMutations(records: MutationRecord[]) {
    let changed = false;
    for (const record of records) {
      // Ignore SVG animation attributes. Child changes may install new HTML targets.
      if (
        record.type === "attributes" &&
        !(record.target instanceof HTMLElement)
      )
        continue;
      changed = true;
      if (!intersection || !selector) continue;
      if (!attributeFilter) {
        if (root.contains(record.target) || record.type === "attributes")
          targetsChanged = true;
      } else if (record.type === "attributes") {
        const { target, attributeName } = record;
        if (
          target instanceof Element &&
          attributeName &&
          attributeFilter.attributes.has(attributeName)
        )
          changedBranches.add(target.contains(root) ? root : target);
      } else if (
        root.contains(record.target) ||
        !ancestors?.some((parent) => parent === record.target)
      ) {
        for (const node of [...record.addedNodes, ...record.removedNodes])
          if (node instanceof Element) changedBranches.add(node);
      }
    }
    return changed;
  }

  function observeAncestry() {
    const current: HTMLElement[] = [];
    for (let parent = root.parentElement; parent; parent = parent.parentElement)
      current.push(parent);
    if (
      ancestors?.length === current.length &&
      current.every((parent, index) => parent === ancestors?.[index])
    )
      return;
    ancestors = current;
    targetsChanged = true;
    mutation.disconnect();
    mutation.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    for (const parent of current)
      mutation.observe(parent, { childList: true, attributes: true });
  }

  function setTarget(element: Element, selected: boolean) {
    if (!(element instanceof HTMLElement)) return;
    if (selected) {
      if (attributeFilter)
        for (
          let node: Element | null = element;
          node && node !== root;
          node = node.parentElement
        )
          targetBranches.add(node);
      if (targets.has(element)) return;
      targets.add(element);
      intersection?.observe(element);
    } else if (targets.delete(element)) {
      intersection?.unobserve(element);
      intersecting.delete(element);
      visible.delete(element);
    }
  }

  function syncTargets() {
    if (targetsChanged) {
      const current = new Set(
        selector ? root.querySelectorAll(selector) : [root],
      );
      for (const element of targets)
        if (!current.has(element)) setTarget(element, false);
      for (const element of current) setTarget(element, true);
      targetsChanged = false;
    } else if (selector && attributeFilter) {
      let pruneDetached = false;
      for (const branch of changedBranches) {
        if (!root.contains(branch)) {
          if (targetBranches.has(branch)) pruneDetached = true;
          continue;
        }
        setTarget(branch, branch !== root && branch.matches(selector));
        if (!branch.childElementCount) continue;
        for (const candidate of branch.querySelectorAll(
          attributeFilter.candidates,
        ))
          setTarget(candidate, candidate.matches(selector));
      }
      // 目标可能已从移除的子树移到别处，按登记身份清理。
      if (pruneDetached)
        for (const element of targets)
          if (!root.contains(element)) setTarget(element, false);
    }
    changedBranches.clear();
  }

  function update() {
    if (!alive) return;
    applyMutations(mutation.takeRecords());
    observeAncestry();
    if (intersection && (targetsChanged || changedBranches.size)) syncTargets();
    for (const element of intersecting) {
      if (!root.contains(element)) {
        setTarget(element, false);
        continue;
      }
      const presented = isElementVisible(element);
      if (!presented) visible.delete(element);
      else if (!visible.has(element)) {
        visible.add(element);
        onVisible?.(element);
      }
    }
    onChange?.();
  }
  if (!observers.size) connect();
  observers.add(subscription);
  update();
  return () => {
    alive = false;
    mutation.disconnect();
    intersection?.disconnect();
    resize?.disconnect();
    observers.delete(subscription);
    pending.delete(subscription);
    if (!observers.size) {
      disconnect?.();
      disconnect = undefined;
    }
  };
}

/** 默认要求窗口聚焦。仅呈现动效与时间时可按视区判断。 */
export function useContentVisibility(
  root: RefObject<HTMLElement | null>,
  enabled: boolean,
  mode: "foreground" | "viewport" = "foreground",
) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = root.current;
    if (!enabled || !element) return;
    const check = mode === "viewport" ? isElementInViewport : isElementVisible;
    return observeContentPresentation({
      root: element,
      onChange: () => setVisible(check(element)),
    });
  }, [root, enabled, mode]);
  return enabled && visible;
}
