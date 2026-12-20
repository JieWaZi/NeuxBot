import { useEffect, useState } from "react";
import { SettingsCopyButton } from "./settings-copy-button";

/** 仅用于已发布的服务地址和占位配置，反馈随地址更新或短暂显示后复原。 */
export function IntegrationCopyButton({
  value,
  label,
  successLabel,
  disabled,
  showLabel = false,
  onErrorChange,
}: {
  value: string;
  label: string;
  successLabel: string;
  disabled: boolean;
  showLabel?: boolean;
  onErrorChange: (failed: boolean) => void;
}) {
  const [copied, setCopied] = useState<string>();
  const done = copied === value;
  const text = done ? successLabel : label;
  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(undefined), 1800);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  async function copy() {
    onErrorChange(false);
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
    } catch {
      setCopied(undefined);
      onErrorChange(true);
    }
  }
  return (
    <SettingsCopyButton
      label={text}
      copied={done}
      disabled={disabled}
      showLabel={showLabel}
      onClick={copy}
    />
  );
}
