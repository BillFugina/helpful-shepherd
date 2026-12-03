import { useQuery } from '@tanstack/react-query'
import { useTRPC } from './trpc'

/**
 * demo or production, from the server's health check. Undefined until it
 * answers (or if it can't), and callers show demo features only on 'demo', so
 * a production copy never flashes a "Try the demo" button.
 */
export function useAppMode(): 'demo' | 'production' | undefined {
  const trpc = useTRPC()
  return useQuery(trpc.health.queryOptions()).data?.mode
}
