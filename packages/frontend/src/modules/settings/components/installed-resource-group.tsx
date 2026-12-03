import type { ReactNode } from "react";

import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import { SettingsCard, SettingsGroup } from "./settings-section-layout";

export function InstalledResourceGroup({
  title,
  empty,
  pending,
  refreshing,
  error,
  onRetry,
  children,
}: {
  title: string;
  empty: boolean;
  pending: boolean;
  refreshing: boolean;
  error: unknown;
  onRetry: () => void;
  children: ReactNode;
}) {
  if (empty) {
    if (!pending && !error) return null;
    return (
      <div role="group" aria-label={title}>
        <QueryState dense pending={pending} error={error} onRetry={onRetry} />
      </div>
    );
  }

  return (
    <SettingsGroup title={title}>
      <SettingsCard className="grid min-w-0 gap-1 p-2">{children}</SettingsCard>
      {error ? (
        <QueryRefreshError
          error={error}
          pending={refreshing}
          onRetry={onRetry}
        />
      ) : null}
    </SettingsGroup>
  );
}
