import { i18n } from "@/shared/i18n";
import { localizedNumberFormat } from "@/shared/i18n/format";
const integer = localizedNumberFormat();
const decimal = localizedNumberFormat({
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const standard = localizedNumberFormat({ maximumFractionDigits: 1 });
const compact = localizedNumberFormat({
  notation: "compact",
  maximumFractionDigits: 1,
});

export function formatUsageTokens(value: number): string {
  const locale = i18n.resolvedLanguage ?? "zh-CN";
  if (!locale.startsWith("zh")) {
    return (value >= 10_000 ? compact : standard).format(value);
  }
  if (value >= 100_000_000) return `${decimal.format(value / 100_000_000)}亿`;
  if (value >= 10_000) return `${decimal.format(value / 10_000)}万`;
  return integer.format(value);
}
