"use client";

import { useState } from "react";
import {
  classifyTableState,
  resolveRefreshOverride,
  type RefreshOverride,
  type TableState,
} from "@/lib/views/server-detail-state";

export interface UseTableRefreshOptions<T> {
  signature: string;
  fallback: T;
  total: (data: T) => number;
  registryTotal: (data: T) => number;
  filterActive?: boolean;
  initialLoading?: boolean;
  load: () => Promise<T>;
}

export interface UseTableRefreshResult<T> {
  data: T;
  state: TableState;
  refreshing: boolean;
  error: boolean;
  refresh: () => Promise<void>;
}

/**
 * Shared client behavior for every server-detail table: old rows stay visible
 * during background refresh and on errors, and refreshed content only wins
 * while the server-rendered signature still matches.
 */
export function useTableRefresh<T>({
  signature,
  fallback,
  total,
  registryTotal,
  filterActive = false,
  initialLoading = false,
  load,
}: UseTableRefreshOptions<T>): UseTableRefreshResult<T> {
  const [override, setOverride] = useState<RefreshOverride<T> | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);
  const data = resolveRefreshOverride(override, signature, fallback);

  async function refresh(): Promise<void> {
    setRefreshing(true);
    setError(false);

    try {
      const next = await load();
      setOverride({ signature, data: next });
    } catch {
      setError(true);
    } finally {
      setRefreshing(false);
    }
  }

  return {
    data,
    state: classifyTableState({
      loading: initialLoading,
      refreshing,
      error,
      total: total(data),
      registryTotal: registryTotal(data),
      filterActive,
    }),
    refreshing,
    error,
    refresh,
  };
}
