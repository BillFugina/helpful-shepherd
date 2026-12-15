import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { CHECKLIST_STATUS_LABELS, type ChecklistStatus } from '../../shared/riders'
import { SPECIAL_EVENT_LABEL } from '../../shared/roster'
import { errorText } from '../lib/errors'
import { displayName, formatDate, useCan } from '../lib/fields'
import { useTRPC } from '../lib/trpc'

const INTRO =
  'Upload a performer’s rider on the show’s Documents page, and Claude reads it into a checklist here. Read each rider yourself too, since Claude can miss or misread a line.'
const NO_KEY = 'Reading riders isn’t set up yet. Add ANTHROPIC_API_KEY in Vercel, then press Read again on each rider.'
const READ_AGAIN_WARNING = 'Read this rider again? Its checklist is rebuilt and the ticks are cleared.'

type Item = { id: string; section: string; text: string; done: boolean }

/** The items in order, grouped under their sections. */
function bySection(items: Item[]): [string, Item[]][] {
  const groups = new Map<string, Item[]>()
  for (const item of items) groups.set(item.section, [...(groups.get(item.section) ?? []), item])
  return [...groups]
}

/**
 * Rider requirements: one checklist per rider, read from the rider the
 * Company Manager uploaded on a show's Documents page.
 */
export function RiderRequirementsPage() {
  const trpc = useTRPC()
  const can = useCan()
  const queryClient = useQueryClient()
  const checklists = useQuery(trpc.riders.checklists.queryOptions())
  const refresh = () => queryClient.invalidateQueries({ queryKey: trpc.riders.checklists.queryKey() })
  const readAgain = useMutation(trpc.riders.read.mutationOptions({ onSuccess: refresh }))
  const [error, setError] = useState<string | null>(null)
  const edit = can('documents', 'edit')

  if (checklists.isPending) return <p className="muted">Loading…</p>
  if (checklists.error) return <p className="error">{errorText(checklists.error)}</p>
  const { riders, claudeReady } = checklists.data
  const waiting = riders.some((r) => r.checklistStatus === 'waiting')

  async function onReadAgain(rider: { id: string; items: Item[] }) {
    if (rider.items.some((i) => i.done) && !window.confirm(READ_AGAIN_WARNING)) return
    setError(null)
    try {
      await readAgain.mutateAsync({ id: rider.id })
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <section>
      <div className="title-row">
        <h1>Rider requirements</h1>
        {waiting ? (
          <button type="button" onClick={() => void refresh()} disabled={checklists.isFetching}>
            Check for new checklists
          </button>
        ) : null}
      </div>
      <p className="muted">{INTRO}</p>
      {claudeReady ? null : <p className="warning">{NO_KEY}</p>}
      {error ? <p className="error">{error}</p> : null}
      {riders.length === 0 ? <p className="muted">No riders yet.</p> : null}
      {riders.map((r) => (
        <article key={r.id} className="card wide subsection">
          <div className="title-row">
            <div>
              <h2>{displayName(r)}</h2>
              <div className="muted small">
                <Link to={`/productions/${r.productionId}/documents`}>{r.productionTitle}</Link>
              </div>
              <div className="muted small">{riderLine(r)}</div>
            </div>
            {edit && r.hasFile && r.checklistStatus !== 'waiting' ? (
              <button type="button" disabled={readAgain.isPending} onClick={() => void onReadAgain(r)}>
                Read again
              </button>
            ) : null}
          </div>
          <Checklist status={r.checklistStatus} note={r.checklistNote} items={r.items} edit={edit} onError={setError} />
        </article>
      ))}
    </section>
  )
}

/** Role, season, opening, file name and progress, on one line. */
function riderLine(r: {
  role: string
  seasonName: string | null
  opening: string | null
  fileName: string
  checklistStatus: ChecklistStatus
  items: Item[]
}): string {
  const parts = [r.role, r.seasonName ?? SPECIAL_EVENT_LABEL]
  if (r.opening) parts.push(`opens ${formatDate(r.opening)}`)
  parts.push(r.fileName)
  if (r.checklistStatus !== 'reading' && r.items.length) {
    parts.push(`${r.items.filter((i) => i.done).length} of ${r.items.length} done`)
  }
  return parts.join(' · ')
}

/** One rider's checklist, or why there isn't one yet. */
function Checklist({
  status,
  note,
  items,
  edit,
  onError,
}: {
  status: ChecklistStatus
  note: string | null
  items: Item[]
  edit: boolean
  onError: (message: string | null) => void
}) {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const tick = useMutation(
    trpc.riders.setItemDone.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.riders.checklists.queryKey() }),
    }),
  )

  // A failed or keyless reread keeps the earlier checklist, so it stays usable
  // under the message. While a reread runs, ticks would be replaced, so they wait.
  const message =
    status === 'ready' ? null : note ? `${CHECKLIST_STATUS_LABELS[status]}. ${note}` : CHECKLIST_STATUS_LABELS[status]
  const statusLine = message ? <p className={status === 'failed' ? 'error' : 'muted'}>{message}</p> : null
  if (items.length === 0) {
    return statusLine ?? <p className="muted">Claude found no requirements in this rider.</p>
  }
  const canTick = edit && status !== 'reading' && !tick.isPending

  async function onTick(id: string, done: boolean) {
    onError(null)
    try {
      await tick.mutateAsync({ id, done })
    } catch (e) {
      onError(errorText(e))
    }
  }

  return (
    <>
      {statusLine}
      {bySection(items).map(([section, list]) => (
        <div key={section} className="subsection">
          <h3>{section}</h3>
          <ul className="checklist">
            {list.map((item) => (
              <li key={item.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={item.done}
                    disabled={!canTick}
                    onChange={(e) => void onTick(item.id, e.target.checked)}
                  />
                  <span className={item.done ? 'muted strike' : undefined}>{item.text}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  )
}
