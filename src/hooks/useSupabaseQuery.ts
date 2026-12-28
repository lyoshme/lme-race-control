import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';

interface QueryState<T> {
  data: T | null;
  loading: boolean;
  error: Error | null;
  /** Принудительно перезапросить. */
  refresh: () => Promise<void>;
}

interface RealtimeFilter {
  table: string;
  /** Фильтр в формате PostgREST: например 'championship_id=eq.UUID' */
  filter?: string;
  includeDeletes?: boolean;
}

/**
 * Подписка на одиночный запрос с автоматическим пере-запросом при изменении
 * связанной таблицы через Supabase Realtime.
 *
 * fetcher вызывается при mount и при любом INSERT/UPDATE/DELETE на realtime-канале.
 * Передавай стабильный fetcher (через useCallback) — иначе будет лишний цикл.
 */
export function useSupabaseQuery<T>(
  fetcher: () => Promise<T>,
  realtime?: RealtimeFilter[],
  deps: React.DependencyList = [],
): QueryState<T> {
  // Keep data and in-flight requests tied to the dependency scope.
  const scope = useMemo(() => ({ fetcher, sequence: 0 }), deps);
  scope.fetcher = fetcher;
  const [state, setState] = useState<Omit<QueryState<T>, 'refresh'> & { scope: typeof scope }>(
    () => ({ scope, data: null, loading: true, error: null }),
  );

  const refresh = useCallback(async () => {
    const sequence = ++scope.sequence;
    try {
      const data = await scope.fetcher();
      if (sequence !== scope.sequence) return;
      setState((previous) => previous.scope === scope
        ? { scope, data, loading: false, error: null }
        : previous);
    } catch (e) {
      if (sequence !== scope.sequence) return;
      const error = e instanceof Error ? e : new Error(String(e));
      setState((previous) => previous.scope === scope
        ? { scope, data: null, loading: false, error }
        : previous);
    }
  }, [scope]);

  useEffect(() => {
    setState({ scope, data: null, loading: true, error: null });
    void refresh();
    return () => { scope.sequence++; };
  }, [scope, refresh]);

  // Realtime
  useEffect(() => {
    if (!realtime || realtime.length === 0) return;
    const channelName = `lmerc:${Math.random().toString(36).slice(2)}`;
    let chan = supabase.channel(channelName);
    const refetch = () => { void refresh(); };
    for (const rt of realtime) {
      const filter = { schema: 'public', table: rt.table, filter: rt.filter };
      if (rt.filter && rt.includeDeletes) {
        // Deletions can contain only the primary key. Re-read the scoped
        // query instead of relying on the deleted row's season or championship.
        chan = chan
          .on('postgres_changes', { ...filter, event: 'INSERT' }, refetch)
          .on('postgres_changes', { ...filter, event: 'UPDATE' }, refetch)
          .on('postgres_changes', { schema: 'public', table: rt.table, event: 'DELETE' }, refetch);
      } else {
        chan = chan.on('postgres_changes', { ...filter, event: '*' }, refetch);
      }
    }
    chan.subscribe((status) => {
      if (status === 'SUBSCRIBED') refetch();
    });
    return () => {
      void supabase.removeChannel(chan);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  if (state.scope !== scope) return { data: null, loading: true, error: null, refresh };
  const { data, loading, error } = state;
  return { data, loading, error, refresh };
}
