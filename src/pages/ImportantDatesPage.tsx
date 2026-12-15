import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import {
  importantDatesFromDocx,
  importantDatesFromText,
  MAX_IMPORTANT_DATES,
  MAX_ITEM_LENGTH,
  sortDates,
  unzipEntry,
  type ImportResult,
} from '../../shared/importantDates'
import { homePath } from '../../shared/roster'
import { localDate, THEATRE_TZ } from '../../shared/time'
import { errorText } from '../lib/errors'
import { formatDate, useCan } from '../lib/fields'
import { homeQueryKey } from '../lib/home'
import { useTRPC } from '../lib/trpc'

type Draft = { key: number; on: string; item: string; highlighted: boolean }

/** A browser's own inflate, for the compressed parts of a .docx. */
async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** Reads a .docx or a text file into dates. Nothing leaves the browser. */
async function readFile(file: File, fallbackYear: number): Promise<ImportResult> {
  if (/\.docx$/i.test(file.name)) {
    const xml = await unzipEntry(new Uint8Array(await file.arrayBuffer()), 'word/document.xml', inflateRaw)
    if (!xml) throw new Error('That file doesn’t look like a Word document.')
    return importantDatesFromDocx(new TextDecoder().decode(xml), fallbackYear)
  }
  return importantDatesFromText(await file.text(), fallbackYear)
}

function weekday(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
}

/** One day's items together, in order. */
function byDay<T extends { on: string }>(list: T[]): [string, T[]][] {
  const days = new Map<string, T[]>()
  for (const d of list) days.set(d.on, [...(days.get(d.on) ?? []), d])
  return [...days]
}

/**
 * A show's important dates: design deadlines, production meetings, tech and
 * performances. Import them from the show's dates document (a .docx, or text
 * pasted from it), check them, then save.
 */
export function ImportantDatesPage() {
  const { productionId = '' } = useParams()
  const trpc = useTRPC()
  const can = useCan()
  const production = useQuery(trpc.productions.get.queryOptions({ id: productionId }))
  const [editing, setEditing] = useState(false)

  if (production.isPending) return <p className="muted">Loading…</p>
  if (production.error) return <p className="error">{errorText(production.error)}</p>
  const p = production.data
  const today = localDate(new Date(), THEATRE_TZ)
  const next = p.importantDates.find((d) => d.on >= today)

  return (
    <section>
      <p className="crumbs">
        <Link to={homePath(p.seasonId)}>{p.seasonName}</Link> · {p.title}
      </p>
      <div className="title-row">
        <h1>Important dates for {p.title}</h1>
        {can('general', 'edit') && !editing ? (
          <button type="button" onClick={() => setEditing(true)}>
            {p.importantDates.length ? 'Edit or import' : 'Import dates'}
          </button>
        ) : null}
      </div>
      {editing ? (
        <DatesEditor
          productionId={p.id}
          seasonId={p.seasonId}
          saved={p.importantDates}
          fallbackYear={Number((p.rehearsalStart ?? p.opening ?? today).slice(0, 4))}
          onDone={() => setEditing(false)}
        />
      ) : p.importantDates.length ? (
        <>
          <p className="muted">
            {p.importantDates.length} {p.importantDates.length === 1 ? 'item' : 'items'}
            {next ? `, next on ${weekday(next.on)} ${formatDate(next.on)}` : ', all past'}. Bold items are the ones
            marked important in the document.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>What’s due or happening</th>
                </tr>
              </thead>
              <tbody>
                {byDay(p.importantDates).map(([on, items]) => (
                  <tr key={on} className={on < today ? 'muted' : undefined}>
                    <td>
                      {weekday(on)} {formatDate(on)}
                      {next && on === next.on ? <span className="chip">Next</span> : null}
                    </td>
                    <td>
                      <ul className="plain">
                        {items.map((d) => (
                          <li key={d.id}>{d.highlighted ? <strong>{d.item}</strong> : d.item}</li>
                        ))}
                      </ul>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : !editing ? (
        <p className="muted">
          No dates yet. Import the show’s important dates document (a Word file, or text pasted from it) and check the
          dates before saving.
        </p>
      ) : null}
    </section>
  )
}

function DatesEditor({
  productionId,
  seasonId,
  saved,
  fallbackYear,
  onDone,
}: {
  productionId: string
  seasonId: string | null
  saved: { on: string; item: string; highlighted: boolean }[]
  fallbackYear: number
  onDone: () => void
}) {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const [rows, setRows] = useState<Draft[]>(() => saved.map((d, i) => ({ ...d, key: i + 1 })))
  const [pasted, setPasted] = useState('')
  const [imported, setImported] = useState<{ from: string; count: number; skipped: string[]; replaced: number } | null>(
    null,
  )
  const [readError, setReadError] = useState<string | null>(null)
  const [showErrors, setShowErrors] = useState(false)
  const save = useMutation(
    trpc.productions.update.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: trpc.productions.get.queryKey({ id: productionId }) })
        await queryClient.invalidateQueries({ queryKey: homeQueryKey(trpc, seasonId) })
        onDone()
      },
    }),
  )

  const nextKey = () => Math.max(0, ...rows.map((r) => r.key)) + 1
  const set = (key: number, patch: Partial<Draft>) =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)))

  function applyResult(from: string, result: ImportResult) {
    setReadError(null)
    if (!result.dates.length) {
      setReadError(
        `No dates found in ${from}. The document should have a date like 10/12/26 at the start of each row or line.`,
      )
      return
    }
    setImported({ from, count: result.dates.length, skipped: result.skipped, replaced: rows.length })
    setRows(result.dates.slice(0, MAX_IMPORTANT_DATES).map((d, i) => ({ ...d, key: i + 1 })))
    setShowErrors(false)
  }

  async function load(file: File) {
    try {
      applyResult(file.name, await readFile(file, fallbackYear))
    } catch (e) {
      setReadError(e instanceof Error ? e.message : 'That file couldn’t be read.')
    }
  }

  const invalid = rows.some((r) => !r.on || !r.item.trim())
  function submit() {
    if (invalid) {
      setShowErrors(true)
      return
    }
    save.mutate({
      id: productionId,
      importantDates: sortDates(rows).map((r) => ({ on: r.on, item: r.item.trim(), highlighted: r.highlighted })),
    })
  }

  return (
    <div className="card wide">
      <h2>Import from the dates document</h2>
      <p className="muted small">
        A Word file (.docx) with a date at the start of each row, like 10/12/26, and that day’s items beside it. From
        Google Docs, use File, Download, Microsoft Word. Or copy the whole table and paste it below.
      </p>
      <div className="grid">
        <label>
          Word file
          <input
            type="file"
            accept=".docx,.txt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void load(f)
              e.target.value = ''
            }}
          />
        </label>
        <label className="span-all">
          Or paste the dates
          <textarea
            rows={5}
            value={pasted}
            placeholder={'10/12/26\tPreliminary scenic design due\n11/30/26\tFirst production meeting'}
            onChange={(e) => setPasted(e.target.value)}
          />
        </label>
      </div>
      <p className="actions">
        <button
          type="button"
          className="secondary"
          disabled={!pasted.trim()}
          onClick={() => applyResult('the pasted text', importantDatesFromText(pasted, fallbackYear))}
        >
          Read pasted dates
        </button>
      </p>
      {readError ? <p className="error">{readError}</p> : null}
      {imported ? (
        <div className="card">
          <p>
            Read {imported.count} {imported.count === 1 ? 'item' : 'items'} from {imported.from}
            {imported.replaced ? `, in place of the ${imported.replaced} in the list` : ''}. Check them below; nothing
            is saved until you press Save.
          </p>
          {imported.count > MAX_IMPORTANT_DATES ? (
            <p className="error small">Only the first {MAX_IMPORTANT_DATES} are kept.</p>
          ) : null}
          {imported.skipped.length ? (
            <details>
              <summary className="small">
                {imported.skipped.length} {imported.skipped.length === 1 ? 'line has' : 'lines have'} no date I could
                read and {imported.skipped.length === 1 ? 'was' : 'were'} left out
              </summary>
              <ul className="plain small muted">
                {imported.skipped.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}

      <h2>Dates</h2>
      {rows.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>What’s due or happening</th>
                <th>Important</th>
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
                      aria-label={`Item ${i + 1} date`}
                      value={r.on}
                      required
                      onChange={(e) => set(r.key, { on: e.target.value })}
                    />
                    {showErrors && !r.on ? <span className="error small">Pick a date</span> : null}
                  </td>
                  <td>
                    <input
                      type="text"
                      aria-label={`Item ${i + 1}`}
                      value={r.item}
                      maxLength={MAX_ITEM_LENGTH}
                      required
                      onChange={(e) => set(r.key, { item: e.target.value })}
                    />
                    {showErrors && !r.item.trim() ? <span className="error small">Say what’s due</span> : null}
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Item ${i + 1} is important`}
                      checked={r.highlighted}
                      onChange={(e) => set(r.key, { highlighted: e.target.checked })}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="link"
                      onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}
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
        <p className="muted small">No dates in the list.</p>
      )}
      <p className="actions">
        <button
          type="button"
          className="link"
          disabled={rows.length >= MAX_IMPORTANT_DATES}
          onClick={() =>
            setRows((list) => [
              ...list,
              { key: nextKey(), on: list[list.length - 1]?.on ?? '', item: '', highlighted: false },
            ])
          }
        >
          Add a date
        </button>
      </p>
      {save.error ? <p className="error">{errorText(save.error)}</p> : null}
      <p className="actions">
        <button type="button" disabled={save.isPending} onClick={submit}>
          {save.isPending ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="secondary" onClick={onDone}>
          Cancel
        </button>
      </p>
    </div>
  )
}
