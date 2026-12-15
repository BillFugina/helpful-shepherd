import type { useTRPC } from './trpc'

/**
 * The query behind the page that lists a production: its season's page, or
 * Special events for one in no season. Invalidate it after a change there.
 */
export function homeQueryKey(trpc: ReturnType<typeof useTRPC>, seasonId: string | null | undefined) {
  return seasonId ? trpc.seasons.dashboard.queryKey({ id: seasonId }) : trpc.seasons.events.queryKey()
}
