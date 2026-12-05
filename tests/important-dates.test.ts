import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  importantDatesFromDocx,
  importantDatesFromText,
  readDate,
  sortDates,
  unzipEntry,
} from '../shared/importantDates.js'

const inflate = async (b: Uint8Array) => {
  const { inflateRawSync } = await import('node:zlib')
  return new Uint8Array(inflateRawSync(b))
}

/** A zip with sizes only in the central directory, the way Word and Google Docs write a .docx. */
function zip(files: Record<string, string>): Uint8Array {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name)
    const raw = Buffer.from(text)
    const data = deflateRawSync(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0808, 6) // data descriptor + UTF-8: sizes are zero here
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(nameBytes.length, 26)
    const descriptor = Buffer.alloc(16)
    descriptor.writeUInt32LE(0x08074b50, 0)
    descriptor.writeUInt32LE(data.length, 8)
    descriptor.writeUInt32LE(raw.length, 12)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0808, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, data, descriptor)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + data.length + descriptor.length
  }
  const dir = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, dir, end]))
}

const run = (text: string, bold = false) =>
  `<w:r><w:rPr>${bold ? '<w:b w:val="1"/>' : '<w:rtl w:val="0"/>'}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`
// The paragraph mark is bold in every cell, the way Google Docs writes it; only runs count.
const para = (...runs: string[]) => `<w:p><w:pPr><w:rPr><w:b w:val="1"/></w:rPr></w:pPr>${runs.join('')}</w:p>`
const cell = (...paras: string[]) => `<w:tc><w:tcPr/>${paras.join('')}</w:tc>`
const row = (...cells: string[]) => `<w:tr>${cells.join('')}</w:tr>`
const doc = (...rows: string[]) =>
  `<?xml version="1.0"?><w:document><w:body><w:p>${run('Sample Show Important Dates', true)}</w:p><w:tbl>${rows.join('')}</w:tbl></w:body></w:document>`

const SAMPLE = doc(
  row(cell(para(run('10/12/26 ', true))), cell(para(run('Preliminary scenic design due')))),
  row(
    cell(para(run('11/30/26', true))),
    cell(
      para(run('**First production meeting**', true)),
      para(run('Rough wig designs due')),
      para(run('Sound &amp; projection list due'), run('', true)),
    ),
  ),
  row(cell(para(run('TBD'))), cell(para(run('Band read')))),
  row(
    cell(para(run('2/5/27', true))),
    cell(para(run('Designer run '), run('**All designers must be present**', true))),
  ),
  row(cell(para(run('2/6/27'))), cell(para(run('Tech 12:00-8:30pm')), para(run('First performance 7:30pm', true)))),
)

describe('reading a dates document', () => {
  it('reads dates as people write them', () => {
    expect(readDate('10/12/26', 2026)).toEqual({ on: '2026-10-12', rest: '' })
    expect(readDate('2/5/2027 Designer run', 2026)).toEqual({ on: '2027-02-05', rest: 'Designer run' })
    expect(readDate('Fri 2/5', 2027)?.on).toBe('2027-02-05')
    expect(readDate('February 5, 2027: tech', 2026)).toEqual({ on: '2027-02-05', rest: 'tech' })
    expect(readDate('Nov 30', 2026)?.on).toBe('2026-11-30')
    expect(readDate('10-12-2026', 2020)?.on).toBe('2026-10-12')
    // A list that runs from December into January moves the year on.
    expect(readDate('1/11', 2026, '2026-12-14')?.on).toBe('2027-01-11')
    // Not dates.
    expect(readDate('10-15 people', 2026)).toBeNull()
    expect(readDate('2/30/27', 2026)).toBeNull()
    expect(readDate('Tech 12:00-8:30pm', 2026)).toBeNull()
  })

  it('reads a .docx table: one item per paragraph, bold runs marked important, unreadable rows listed', async () => {
    const xml = await unzipEntry(
      zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': SAMPLE }),
      'word/document.xml',
      inflate,
    )
    expect(xml).not.toBeNull()
    const { dates, skipped } = importantDatesFromDocx(new TextDecoder().decode(xml!), 2026)
    expect(dates).toEqual([
      { on: '2026-10-12', item: 'Preliminary scenic design due', highlighted: false },
      { on: '2026-11-30', item: 'First production meeting', highlighted: true },
      { on: '2026-11-30', item: 'Rough wig designs due', highlighted: false },
      { on: '2026-11-30', item: 'Sound & projection list due', highlighted: false },
      { on: '2027-02-05', item: 'Designer run (All designers must be present)', highlighted: true },
      { on: '2027-02-06', item: 'Tech 12:00-8:30pm', highlighted: false },
      { on: '2027-02-06', item: 'First performance 7:30pm', highlighted: true },
    ])
    expect(skipped).toEqual(['TBD · Band read'])
  })

  it('finds nothing in a file that is not a zip', async () => {
    expect(
      await unzipEntry(new TextEncoder().encode('not a zip at all, just text'), 'word/document.xml', inflate),
    ).toBeNull()
  })

  it('reads pasted text: a date starts a day, the lines under it are its items', () => {
    const { dates, skipped } = importantDatesFromText(
      'Date\tEvent\n12/14/26\t**Second production meeting**\nFinal wig designs due\n\n1/11\n• Light plot due\n10-15 people at the read',
      2026,
    )
    expect(dates).toEqual([
      { on: '2026-12-14', item: 'Second production meeting', highlighted: true },
      { on: '2026-12-14', item: 'Final wig designs due', highlighted: false },
      { on: '2027-01-11', item: 'Light plot due', highlighted: false },
      { on: '2027-01-11', item: '10-15 people at the read', highlighted: false },
    ])
    expect(skipped).toEqual(['Date Event'])
  })

  it('keeps a pasted row with an unreadable date off the day before', () => {
    const { dates, skipped } = importantDatesFromText(
      '11/30/26\tFirst production meeting\nTBD\tBand read\nBring the band list\n12/2\tDesign check-in',
      2026,
    )
    expect(dates).toEqual([
      { on: '2026-11-30', item: 'First production meeting', highlighted: false },
      { on: '2026-12-02', item: 'Design check-in', highlighted: false },
    ])
    expect(skipped).toEqual(['TBD Band read', 'Bring the band list'])
  })

  it('sorts by date and keeps each day in document order', () => {
    expect(
      sortDates([
        { on: '2027-02-06', item: 'b' },
        { on: '2026-10-12', item: 'a' },
        { on: '2027-02-06', item: 'c' },
      ]).map((d) => d.item),
    ).toEqual(['a', 'b', 'c'])
  })
})
