/*
 * Reading a show's "important dates" document: a two-column table, a date in
 * the first column and one or more items (each its own paragraph or bullet)
 * in the second. Bold items are the ones that matter most, like production
 * meetings and "All designers must be present".
 *
 * Everything here runs in the browser (and in tests): the file is read on the
 * company manager's computer, shown for review, and only the reviewed list is
 * sent to the server.
 */

export const MAX_IMPORTANT_DATES = 500
export const MAX_ITEM_LENGTH = 500

export interface ImportedDate {
  /** ISO date, "2027-02-12". */
  on: string
  item: string
  /** Bold in the document: a meeting or a must-attend. */
  highlighted: boolean
}

export interface ImportResult {
  dates: ImportedDate[]
  /** Rows or lines whose date couldn't be read, so they can be shown, not silently lost. */
  skipped: string[]
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const

const WEEKDAY = String.raw`(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\.?,?\s*`

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null
  return date.toISOString().slice(0, 10)
}

function fullYear(y: string): number {
  const n = Number(y)
  return y.length <= 2 ? 2000 + n : n
}

/**
 * A date at the start of `text`, as people write them in these documents:
 * "10/12/26", "2/5/2027", "Fri 2/5", "February 5, 2027", "Feb 5". A date with
 * no year takes `fallbackYear`, moved on a year if that would put it before
 * `after` (a list that runs from November into February).
 */
export function readDate(
  text: string,
  fallbackYear: number,
  after?: string | null,
): { on: string; rest: string } | null {
  const t = text.trim()
  // "10/12", "10/12/26", "10-12-2026": a "-" or "." needs a year, so "10-15 people" isn't a date.
  const numeric = new RegExp(
    String.raw`^(?:${WEEKDAY})?(\d{1,2})(?:/(\d{1,2})(?:/(\d{2}|\d{4}))?|([.-])(\d{1,2})\4(\d{2}|\d{4}))(?![\d/.-])`,
    'i',
  )
  const named = new RegExp(
    String.raw`^(?:${WEEKDAY})?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?(?!\d)`,
    'i',
  )
  let m = numeric.exec(t)
  let month: number
  let day: number
  let year: string | undefined
  if (m) {
    month = Number(m[1])
    day = Number(m[2] ?? m[5])
    year = m[3] ?? m[6]
  } else {
    m = named.exec(t)
    if (!m) return null
    month = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase() as (typeof MONTHS)[number]) + 1
    day = Number(m[2])
    year = m[3]
  }
  const rest = t
    .slice(m[0].length)
    .replace(/^[\s:,.–—-]+/, '')
    .trim()
  if (year) {
    const on = iso(fullYear(year), month, day)
    return on ? { on, rest } : null
  }
  let on = iso(fallbackYear, month, day)
  if (on && after && on < after) on = iso(fallbackYear + 1, month, day)
  return on ? { on, rest } : null
}

function yearOf(iso: string | null | undefined): number | null {
  return iso && /^\d{4}-/.test(iso) ? Number(iso.slice(0, 4)) : null
}

/** "**…**" is how people mark an item as important in a plain document. */
function starred(item: string): boolean {
  return /\*\*[^*]+/.test(item)
}

function clean(item: string): string {
  return (
    item
      // "Designer Run **All designers must be present**" reads as "Designer Run (All designers must be present)".
      .replace(/([^\s*])\s*\*{2,}([^*]+?)\*{2,}/g, '$1 ($2)')
      .replace(/\*{2,}/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^[•●◦▪\-*]\s*/, '')
      .trim()
      .slice(0, MAX_ITEM_LENGTH)
  )
}

// ---- .docx --------------------------------------------------------------

export type InflateRaw = (data: Uint8Array) => Promise<Uint8Array>

/**
 * One file out of a zip (a .docx is a zip), found through the central
 * directory, since Word and Google Docs write the sizes there and not in the
 * local headers.
 */
export async function unzipEntry(zip: Uint8Array, name: string, inflateRaw: InflateRaw): Promise<Uint8Array | null> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  // The end-of-central-directory record is in the last 64 KB + 22 bytes.
  let eocd = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return null
  const entries = view.getUint16(eocd + 10, true)
  let at = view.getUint32(eocd + 16, true)
  const decoder = new TextDecoder()
  for (let n = 0; n < entries && at + 46 <= zip.length; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) return null
    const method = view.getUint16(at + 10, true)
    const compressedSize = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const extraLength = view.getUint16(at + 30, true)
    const commentLength = view.getUint16(at + 32, true)
    const localOffset = view.getUint32(at + 42, true)
    const entryName = decoder.decode(zip.subarray(at + 46, at + 46 + nameLength))
    if (entryName === name) {
      if (view.getUint32(localOffset, true) !== 0x04034b50) return null
      const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true)
      const data = zip.subarray(start, start + compressedSize)
      if (method === 0) return data
      if (method === 8) return inflateRaw(data)
      return null
    }
    at += 46 + nameLength + extraLength + commentLength
  }
  return null
}

function decodeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

interface Paragraph {
  text: string
  bold: boolean
}

/** A run is bold when its own properties say so (not the paragraph mark's). */
function runIsBold(run: string): boolean {
  const props = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(run)?.[1] ?? ''
  const b = /<w:b(?:\s+w:val="([^"]*)")?\s*\/>/.exec(props)
  return !!b && !['0', 'false', 'off'].includes((b[1] ?? '1').toLowerCase())
}

function paragraphs(cell: string): Paragraph[] {
  const out: Paragraph[] = []
  for (const p of cell.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) ?? []) {
    let text = ''
    let bold = false
    for (const run of p.match(/<w:r[\s>][\s\S]*?<\/w:r>/g) ?? []) {
      let piece = ''
      for (const part of run.match(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>|<w:tab\/>|<w:br\/>/g) ?? []) {
        piece += part.startsWith('<w:t') ? decodeXml(part.replace(/^<w:t[^>]*>|<\/w:t>$/g, '')) : ' '
      }
      if (piece.trim() && runIsBold(run)) bold = true
      text += piece
    }
    if (text.trim()) out.push({ text: text.trim(), bold })
  }
  return out
}

/** The rows of every table in a document.xml, as cells of paragraphs. */
export function docxTableRows(xml: string): Paragraph[][][] {
  return (xml.match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) ?? []).map((row) =>
    (row.match(/<w:tc[\s>][\s\S]*?<\/w:tc>/g) ?? []).map(paragraphs),
  )
}

/** Plain paragraphs outside tables, for documents that are a list rather than a table. */
function docxLooseParagraphs(xml: string): Paragraph[] {
  return paragraphs(xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, ''))
}

/**
 * The dates in a document.xml. `fallbackYear` is for dates written without a
 * year: the production's rehearsal year is the best guess.
 */
export function importantDatesFromDocx(xml: string, fallbackYear: number): ImportResult {
  const dates: ImportedDate[] = []
  const skipped: string[] = []
  let last: string | null = null
  for (const cells of docxTableRows(xml)) {
    const filled = cells.filter((c) => c.length)
    if (!filled.length) continue
    const head = filled[0]!.map((p) => p.text).join(' ')
    const read = readDate(head, yearOf(last) ?? fallbackYear, last)
    if (!read) {
      skipped.push(
        filled
          .flat()
          .map((p) => p.text)
          .join(' · ')
          .slice(0, 200),
      )
      continue
    }
    last = read.on
    // Anything after the date in the first cell counts as an item too ("2/5/27 Designer run").
    const items: Paragraph[] = [
      ...(read.rest ? [{ text: read.rest, bold: filled[0]!.some((p) => p.bold && p.text.includes(read.rest)) }] : []),
      ...filled.slice(1).flat(),
    ]
    for (const p of items) {
      const item = clean(p.text)
      if (item) dates.push({ on: read.on, item, highlighted: p.bold || starred(p.text) })
    }
  }
  if (!dates.length) {
    // No table of dates: read the paragraphs as text instead.
    const text = docxLooseParagraphs(xml)
      .map((p) => (p.bold ? `**${p.text}**` : p.text))
      .join('\n')
    return importantDatesFromText(text, fallbackYear)
  }
  return { dates, skipped }
}

// ---- pasted text --------------------------------------------------------

/**
 * Dates from pasted text: a line that starts with a date starts a new day, and
 * the lines under it are that day's items. Copying the table out of Google
 * Docs or Word gives exactly this, sometimes with the first item on the
 * date's own line after a tab. Text wrapped in ** counts as bold.
 */
export function importantDatesFromText(text: string, fallbackYear: number): ImportResult {
  const dates: ImportedDate[] = []
  const skipped: string[] = []
  // current is the day that following lines belong to; last is the latest
  // date read, kept for the year and order even after an unreadable row.
  let current: string | null = null
  let last: string | null = null
  const add = (raw: string) => {
    const bold = starred(raw)
    const item = clean(raw)
    if (item && current) dates.push({ on: current, item, highlighted: bold })
  }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const cells = line.split('\t')
    // A table row whose first cell isn't a date (like "TBD") is unreadable:
    // report it, and keep its lines off the day before.
    const head = cells[0] ?? ''
    if (cells.length > 1 && head.trim()) {
      const first = head.replace(/\*\*/g, '')
      if (!readDate(first, yearOf(last) ?? fallbackYear, last)) {
        skipped.push(line.replace(/\t+/g, ' ').trim().slice(0, 200))
        current = null
        continue
      }
    }
    for (const cell of cells) {
      if (!cell.trim()) continue
      const read = readDate(cell.replace(/\*\*/g, ''), yearOf(last) ?? fallbackYear, last)
      if (read) {
        current = read.on
        last = read.on
        if (read.rest) add(cell.includes('**') ? `**${read.rest}**` : read.rest)
      } else if (current) {
        add(cell)
      } else {
        skipped.push(cell.trim().slice(0, 200))
      }
    }
  }
  return { dates, skipped }
}

/** Sorted by date, keeping each day's items in their document order. */
export function sortDates<T extends { on: string }>(list: T[]): T[] {
  return list
    .map((d, i) => ({ d, i }))
    .sort((a, b) => (a.d.on < b.d.on ? -1 : a.d.on > b.d.on ? 1 : a.i - b.i))
    .map((x) => x.d)
}
