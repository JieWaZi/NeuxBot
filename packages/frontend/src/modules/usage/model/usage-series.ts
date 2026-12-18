import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Database,
  Sparkles,
} from "lucide-react";

export const usageSeries = [
  { key: "input", color: "text-usage-input", icon: ArrowDownToLine },
  {
    key: "output",
    color: "text-usage-output",
    icon: ArrowUpFromLine,
  },
  { key: "cacheWrite", color: "text-usage-cache-write", icon: Database },
  { key: "cacheRead", color: "text-usage-cache-read", icon: Sparkles },
] as const;
