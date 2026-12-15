import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { errorText } from '../lib/errors'
import { useCan } from '../lib/fields'
import { useTRPC } from '../lib/trpc'
import { ProductionCard, ProductionForm } from './SeasonPage'

/**
 * Special events: concerts and one-offs that aren't part of a season. Each
 * works like a season's production, with people, dates, contracts and
 * documents.
 */
export function EventsPage() {
  const trpc = useTRPC()
  const can = useCan()
  const events = useQuery(trpc.seasons.events.queryOptions())
  const [adding, setAdding] = useState(false)

  if (events.isPending) return <p className="muted">Loading…</p>
  if (events.error) return <p className="error">{errorText(events.error)}</p>
  const { productions } = events.data

  return (
    <section>
      <div className="title-row">
        <h1>Special events</h1>
        {can('general', 'edit') && !adding ? (
          <button type="button" onClick={() => setAdding(true)}>
            Add event
          </button>
        ) : null}
      </div>
      <p className="muted">Concerts and one-off events that aren’t part of a season.</p>
      {adding ? <ProductionForm seasonId={null} onDone={() => setAdding(false)} /> : null}
      {productions.length === 0 && !adding ? <p className="muted">No special events yet.</p> : null}
      {productions.map((p) => (
        <ProductionCard key={p.id} seasonId={null} production={p}>
          {can('general', 'edit') ? (
            <DeleteEventButton id={p.id} title={p.title ?? 'this event'} people={p.engagements.length} />
          ) : null}
        </ProductionCard>
      ))}
    </section>
  )
}

/** Deletes an event, with its performances and important dates, once nobody is on it. */
function DeleteEventButton({ id, title, people }: { id: string; title: string; people: number }) {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const remove = useMutation(trpc.productions.remove.mutationOptions())
  const blocked = `${people === 1 ? '1 person is' : `${people} people are`} on this event. Take them off first to delete it.`
  async function onClick() {
    if (!window.confirm(`Delete ${title}, with its performances and important dates? This can't be undone.`)) return
    await remove.mutateAsync({ id })
    await queryClient.invalidateQueries({ queryKey: trpc.seasons.events.queryKey() })
    await queryClient.invalidateQueries({ queryKey: trpc.productions.list.queryKey() })
  }
  return (
    <div className="actions">
      <button type="button" className="danger" disabled={remove.isPending || people > 0} onClick={() => void onClick()}>
        {remove.isPending ? 'Deleting…' : 'Delete event'}
      </button>
      {people > 0 ? <span className="muted small">{blocked}</span> : null}
      {remove.error ? <span className="error">{errorText(remove.error)}</span> : null}
    </div>
  )
}
