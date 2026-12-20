export type PartnerReviewTab = "memory" | "skill";

/** 伙伴资源入口定位记忆与学习中的功能与伙伴。 */
export function partnerReviewSettingsHref(
  wakerId?: string,
  tab: PartnerReviewTab = "memory",
) {
  const params = new URLSearchParams({ tab });
  if (wakerId) params.set("wakerId", wakerId);
  return `/settings/memory?${params}`;
}
