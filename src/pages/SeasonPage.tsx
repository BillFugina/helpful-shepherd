import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import {
  CONTRACT_TYPE_LABELS,
  PIPELINE_LABELS,
  PIPELINE_STATUSES,
  PROGRAM_LABELS,
  type PipelineStatus,
} from '../../shared/roster'
import { parseMoney } from '../../shared/import'
import { required } from '../components/TermsFields'
import { errorText } from '../lib/errors'
import { clockLabel, clockValue, localDate, THEATRE_TZ } from '../../shared/time'
import { displayName, formatDate, moneyValidator, seasonDates, TextInput, useCan } from '../lib/fields'
import { homeQueryKey } from '../lib/home'
import { useTRPC } from '../lib/trpc'
import type { Outputs } from '../lib/types'

/** The season at a glance: each production, its people and where they are in the pipeline. */
export function SeasonPage() {
  const { seasonId = '' } = useParams()
  const trpc = useTRPC()
  const can = useCan()
  const dashboard = useQuery(trpc.seasons.dashboard.queryOptions({ id: seasonId }))
  const [adding, setAdding] = useState(false)

  if (dashboard.isPending) return <p className="muted">Loading…</p>
  if (dashboard.error) return <p className="error">{errorText(dashboard.error)}</p>
  const { season, productions } = dashboard.data
  const total = productions.reduce((n, p) => n + p.engagements.length, 0)

  return (
    <section>
      <p className="crumbs">
        <Link to="/seasons">Seasons</Link>
      </p>
      <div className="title-row">
        <h1>{season.name}</h1>
        {can('general', 'edit') && !adding ? (
          <button type="button" onClick={() => setAdding(true)}>
            Add production
          </button>
        ) : null}
      </div>
      <p className="muted">
        {[
          season.program ? PROGRAM_LABELS[season.program] : null,
          seasonDates(season.firstDate, season.lastDate),
          `${productions.length} productions`,
          `${total} people contracted`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {adding ? <ProductionForm seasonId={season.id} onDone={() => setAdding(false)} /> : null}
      {productions.length === 0 && !adding ? <p className="muted">No productions yet.</p> : null}
      {productions.map((p) => (
        <ProductionCard key={p.id} seasonId={season.id} production={p} />
      ))}
      {can('general', 'edit') ? (
        <DeleteSeasonButton
          id={season.id}
          name={season.name ?? 'this season'}
          productions={productions.length}
          people={total}
        />
      ) : null}
    </section>
  )
}

/** Deletes the season and its productions once nobody is on them. */
function DeleteSeasonButton({
  id,
  name,
  productions,
  people,
}: {
  id: string
  name: string
  productions: number
  people: number
}) {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const remove = useMutation(trpc.seasons.remove.mutationOptions())
  const blocked = `${people === 1 ? '1 person is' : `${people} people are`} on this season's productions. Take them off first to delete it.`
  async function onClick() {
    const shows = productions === 1 ? 'its 1 production' : `its ${productions} productions`
    const ok = window.confirm(
      productions
        ? `Delete ${name} and ${shows}, with their performances and important dates? This can't be undone.`
        : `Delete ${name}? This can't be undone.`,
    )
    if (!ok) return
    await remove.mutateAsync({ id })
    await queryClient.invalidateQueries({ queryKey: trpc.seasons.list.queryKey() })
    await queryClient.invalidateQueries({ queryKey: trpc.productions.list.queryKey() })
    await navigate('/seasons')
  }
  return (
    <div className="actions">
      <button type="button" className="danger" disabled={remove.isPending || people > 0} onClick={() => void onClick()}>
        {remove.isPending ? 'Deleting…' : 'Delete season'}
      </button>
      {people > 0 ? <span className="muted small">{blocked}</span> : null}
      {remove.error ? <span className="error">{errorText(remove.error)}</span> : null}
    </div>
  )
}

export type ProductionRow = Outputs['seasons']['dashboard']['productions'][number]

/** One production with its people, then anything passed as children. `seasonId` is null for a special event. */
export function ProductionCard({
  seasonId,
  production: p,
  children,
}: {
  seasonId: string | null
  production: ProductionRow
  children?: ReactNode
}) {
  const can = useCan()
  const [editing, setEditing] = useState(false)
  const counts = new Map<PipelineStatus, number>()
  for (const e of p.engagements)
    if (e.pipelineStatus) counts.set(e.pipelineStatus, (counts.get(e.pipelineStatus) ?? 0) + 1)
  const showAgent = p.engagements.some((e) => e.agentName !== undefined)

  return (
    <article className="production" data-tour="season-production">
      <header className="title-row">
        <div>
          <h2>{p.title}</h2>
          <p className="muted small">
            Rehearsal {formatDate(p.rehearsalStart)}
            {p.rehearsalStartTime ? `, ${clockLabel(p.rehearsalStartTime)}` : ''} · Tech {formatDate(p.techStart)} ·
            Opens {formatDate(p.opening)} · Closes {formatDate(p.closing)}
          </p>
          <PerformanceSummary performances={p.performances} />
          <NextDate productionId={p.id} dates={p.importantDates} />
        </div>
        {can('general', 'edit') ? (
          <div className="actions">
            <Link className="button" to={`/productions/${p.id}/add`}>
              Add person
            </Link>
            <Link className="button secondary" to={`/productions/${p.id}/import`}>
              Import
            </Link>
            <Link className="button secondary" to={`/productions/${p.id}/dates`}>
              Dates
            </Link>
            {can('contracts', 'view') ? (
              <Link className="button secondary" to={`/productions/${p.id}/contracts`}>
                Contracts
              </Link>
            ) : null}
            {can('documents', 'view') ? (
              <Link className="button secondary" to={`/productions/${p.id}/documents`}>
                Documents
              </Link>
            ) : null}
            <button type="button" className="link" onClick={() => setEditing(!editing)}>
              {editing ? 'Close' : 'Edit details'}
            </button>
          </div>
        ) : can('contracts', 'view') || can('documents', 'view') ? (
          <div className="actions">
            {can('contracts', 'view') ? (
              <Link className="button secondary" to={`/productions/${p.id}/contracts`}>
                Contracts
              </Link>
            ) : null}
            {can('documents', 'view') ? (
              <Link className="button secondary" to={`/productions/${p.id}/documents`}>
                Documents
              </Link>
            ) : null}
          </div>
        ) : null}
      </header>
      {editing ? <ProductionForm seasonId={seasonId} production={p} onDone={() => setEditing(false)} /> : null}
      {p.engagements.length ? (
        <>
          <ul className="chips" aria-label="Pipeline">
            {PIPELINE_STATUSES.filter((s) => counts.get(s)).map((s) => (
              <li key={s} className={`chip status-${s}`}>
                {PIPELINE_LABELS[s]}: {counts.get(s)}
              </li>
            ))}
          </ul>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Contract</th>
                  {showAgent ? <th>Agent</th> : null}
                  <th>Status</th>
                  <th>Conflicts</th>
                </tr>
              </thead>
              <tbody>
                {p.engagements.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <Link to={`/people/${e.person.id}`}>{displayName(e.person)}</Link>
                    </td>
                    <td>
                      <Link to={`/engagements/${e.id}`}>{e.role ?? 'Open'}</Link>
                    </td>
                    <td>{e.contractType ? CONTRACT_TYPE_LABELS[e.contractType] : '–'}</td>
                    {showAgent ? <td>{e.agentName ?? <span className="muted">–</span>}</td> : null}
                    <td>
                      <StatusCell id={e.id} seasonId={seasonId} status={e.pipelineStatus} />
                    </td>
                    <td>{e.conflictCount || <span className="muted">–</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p className="muted">Nobody contracted yet.</p>
      )}
      {children}
    </article>
  )
}

/** The pipeline stage, changeable in place by roles that can edit the roster. */
export function StatusCell({
  id,
  seasonId,
  status,
}: {
  id: string
  /** The production's season, null for a special event, so its page updates; left out where no list shows it. */
  seasonId?: string | null
  status: PipelineStatus | undefined
}) {
  const trpc = useTRPC()
  const can = useCan()
  const queryClient = useQueryClient()
  const setStatus = useMutation(
    trpc.engagements.setStatus.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: trpc.engagements.get.queryKey({ id }) })
        if (seasonId !== undefined) await queryClient.invalidateQueries({ queryKey: homeQueryKey(trpc, seasonId) })
      },
    }),
  )
  if (!status) return <span className="muted">–</span>
  if (!can('general', 'edit')) return <span className={`chip status-${status}`}>{PIPELINE_LABELS[status]}</span>
  return (
    <>
      <select
        aria-label="Pipeline status"
        className={`status-${status}`}
        value={status}
        disabled={setStatus.isPending}
        onChange={(ev) => setStatus.mutate({ id, status: ev.target.value as PipelineStatus })}
      >
        {PIPELINE_STATUSES.map((s) => (
          <option key={s} value={s}>
            {PIPELINE_LABELS[s]}
          </option>
        ))}
      </select>
      {setStatus.error ? <span className="error small"> {errorText(setStatus.error)}</span> : null}
    </>
  )
}

const wholeNumber = ({ value }: { value: string }) =>
  !value.trim() || /^[1-9]\d*$/.test(value.trim()) ? undefined : 'Enter a whole number'

type PerformanceDraft = { key: number; performsOn: string; startsAt: string; note: string }

/** The next important date, so a deadline on the dates document doesn't slip by. */
function NextDate({ productionId, dates }: { productionId: string; dates: ProductionRow['importantDates'] }) {
  if (!dates.length) return null
  const today = localDate(new Date(), THEATRE_TZ)
  const next = dates.filter((d) => d.on >= today)
  const day = next[0]?.on
  const items = next.filter((d) => d.on === day)
  return (
    <p className="small">
      {day ? (
        <>
          Next date: {weekday(day)} {formatDate(day)},{' '}
          {items.map((d, i) => (
            <span key={d.id}>
              {i ? '; ' : ''}
              {d.highlighted ? <strong>{d.item}</strong> : d.item}
            </span>
          ))}{' '}
        </>
      ) : (
        <span className="muted">All of this show’s important dates are past. </span>
      )}
      <Link to={`/productions/${productionId}/dates`}>All dates</Link>
    </p>
  )
}

/** "13 performances, Jan 30, 2027 to Feb 14, 2027", with the list behind a toggle. */
function PerformanceSummary({ performances }: { performances: ProductionRow['performances'] }) {
  if (!performances.length) return <p className="muted small">No performances scheduled yet.</p>
  const first = performances[0]!
  const last = performances[performances.length - 1]!
  return (
    <details className="small">
      <summary className="muted">
        {performances.length} {performances.length === 1 ? 'performance' : 'performances'},{' '}
        {first.performsOn === last.performsOn
          ? formatDate(first.performsOn)
          : `${formatDate(first.performsOn)} to ${formatDate(last.performsOn)}`}
      </summary>
      <ul className="plain">
        {performances.map((x) => (
          <li key={x.id}>
            {weekday(x.performsOn)} {formatDate(x.performsOn)}, {clockLabel(x.startsAt)}
            {x.note ? <span className="muted"> · {x.note}</span> : null}
          </li>
        ))}
      </ul>
    </details>
  )
}

function weekday(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
}

function nextDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10)
}

/** The list of performances: a date, a curtain time and an optional note on each row. */
function PerformancesEditor({
  rows,
  onChange,
  showErrors,
}: {
  rows: PerformanceDraft[]
  onChange: (rows: PerformanceDraft[]) => void
  showErrors: boolean
}) {
  const nextKey = () => Math.max(0, ...rows.map((r) => r.key)) + 1
  const add = () => {
    const last = rows[rows.length - 1]
    onChange([
      ...rows,
      {
        key: nextKey(),
        performsOn: last?.performsOn ? nextDay(last.performsOn) : '',
        startsAt: last?.startsAt ?? '19:30',
        note: '',
      },
    ])
  }
  const set = (key: number, patch: Partial<PerformanceDraft>) =>
    onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  return (
    <fieldset className="span-all">
      <legend>Scheduled performances</legend>
      {rows.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Time</th>
                <th>Note (optional)</th>
                <th>
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.key}>
                  <td>
                    <input
                      type="date"
                      aria-label={`Performance ${i + 1} date`}
                      value={r.performsOn}
                      required
                      onChange={(e) => set(r.key, { performsOn: e.target.value })}
                    />
                    {showErrors && !r.performsOn ? <span className="error small">Pick a date</span> : null}
                  </td>
                  <td>
                    <input
                      type="time"
                      aria-label={`Performance ${i + 1} time`}
                      value={r.startsAt}
                      required
                      onChange={(e) => set(r.key, { startsAt: e.target.value })}
                    />
                    {showErrors && !r.startsAt ? <span className="error small">Pick a time</span> : null}
                  </td>
                  <td>
                    <input
                      type="text"
                      aria-label={`Performance ${i + 1} note`}
                      value={r.note}
                      maxLength={200}
                      placeholder="e.g. Preview, Press opening"
                      onChange={(e) => set(r.key, { note: e.target.value })}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="link"
                      onClick={() => onChange(rows.filter((x) => x.key !== r.key))}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted small">None yet.</p>
      )}
      <button type="button" className="secondary" onClick={add}>
        Add performance
      </button>
    </fieldset>
  )
}

/** Adds or edits a production. `seasonId` is null for a special event. */
export function ProductionForm({
  seasonId,
  production,
  onDone,
}: {
  seasonId: string | null
  production?: ProductionRow
  onDone: () => void
}) {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const create = useMutation(trpc.productions.create.mutationOptions())
  const update = useMutation(trpc.productions.update.mutationOptions())
  const blank = (v: string | null | undefined) => v ?? ''
  const orNull = (v: string) => (v.trim() ? v : null)
  const num = (v: number | null | undefined) => (v == null ? '' : String(v))
  const intOrNull = (v: string) => (v.trim() ? Number(v) : null)
  const [performances, setPerformances] = useState<PerformanceDraft[]>(() =>
    (production?.performances ?? []).map((x, i) => ({
      key: i + 1,
      performsOn: x.performsOn,
      startsAt: clockValue(x.startsAt),
      note: x.note ?? '',
    })),
  )
  const [showErrors, setShowErrors] = useState(false)
  const form = useForm({
    defaultValues: {
      title: blank(production?.title),
      rehearsalStart: blank(production?.rehearsalStart),
      rehearsalStartTime: clockValue(production?.rehearsalStartTime),
      techStart: blank(production?.techStart),
      opening: blank(production?.opening),
      closing: blank(production?.closing),
      venueName: blank(production?.venueName),
      venueCapacity: num(production?.venueCapacity),
      topTicket: production?.topTicketCents == null ? '' : String(production.topTicketCents / 100),
      rehearsalLocation: blank(production?.rehearsalLocation),
    },
    onSubmit: async ({ value }) => {
      if (performances.some((x) => !x.performsOn || !x.startsAt)) {
        setShowErrors(true)
        return
      }
      const fields = {
        title: value.title,
        rehearsalStart: orNull(value.rehearsalStart),
        rehearsalStartTime: value.rehearsalStart && value.rehearsalStartTime ? value.rehearsalStartTime : null,
        techStart: orNull(value.techStart),
        opening: orNull(value.opening),
        closing: orNull(value.closing),
        venueName: orNull(value.venueName),
        venueCapacity: intOrNull(value.venueCapacity),
        topTicketCents: value.topTicket.trim() ? (parseMoney(value.topTicket) ?? null) : null,
        rehearsalLocation: orNull(value.rehearsalLocation),
        performances: [...performances]
          .sort((a, b) => (a.performsOn + a.startsAt).localeCompare(b.performsOn + b.startsAt))
          .map((x) => ({ performsOn: x.performsOn, startsAt: x.startsAt, note: orNull(x.note) })),
      }
      if (production) await update.mutateAsync({ id: production.id, ...fields })
      else await create.mutateAsync({ seasonId, ...fields })
      await queryClient.invalidateQueries({ queryKey: homeQueryKey(trpc, seasonId) })
      if (seasonId) await queryClient.invalidateQueries({ queryKey: trpc.seasons.list.queryKey() })
      onDone()
    },
  })
  const error = create.error ?? update.error
  const busy = create.isPending || update.isPending
  return (
    <form
      className="card wide"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
    >
      <div className="grid">
        <form.Field name="title" validators={{ onChange: required }}>
          {(f) => <TextInput field={f} label="Title" />}
        </form.Field>
        <form.Field name="rehearsalStart">
          {(f) => <TextInput field={f} type="date" label="Rehearsal starts" />}
        </form.Field>
        <form.Field name="rehearsalStartTime">
          {(f) => <TextInput field={f} type="time" label="Rehearsal start time" />}
        </form.Field>
        <form.Field name="techStart">{(f) => <TextInput field={f} type="date" label="Tech starts" />}</form.Field>
        <form.Field name="opening">{(f) => <TextInput field={f} type="date" label="Opening" />}</form.Field>
        <form.Field name="closing">{(f) => <TextInput field={f} type="date" label="Closing" />}</form.Field>
        <form.Field name="venueName">{(f) => <TextInput field={f} label="Venue" />}</form.Field>
        <form.Field name="venueCapacity" validators={{ onChange: wholeNumber }}>
          {(f) => <TextInput field={f} label="Seats" inputMode="numeric" />}
        </form.Field>
        <form.Field name="topTicket" validators={{ onChange: moneyValidator }}>
          {(f) => <TextInput field={f} label="Top ticket price ($)" inputMode="decimal" />}
        </form.Field>
        <form.Field name="rehearsalLocation">
          {(f) => <TextInput field={f} label="First rehearsal location" />}
        </form.Field>
        <PerformancesEditor rows={performances} onChange={setPerformances} showErrors={showErrors} />
      </div>
      <div className="actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Saving…' : production ? 'Save details' : 'Add production'}
        </button>
        <button type="button" className="secondary" onClick={onDone}>
          Cancel
        </button>
      </div>
      {error ? <span className="error">{errorText(error)}</span> : null}
    </form>
  )
}
