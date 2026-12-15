import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { renderText } from '../server/contracts/pdf.js'
import { createDb, type Db } from '../server/db/client.js'
import {
  auditEvent,
  engagement,
  person,
  production,
  rider,
  riderItem,
  season,
  user,
  userRole,
} from '../server/db/schema.js'
import { decryptRiderFile, encryptFile, encryptRiderFile, purgeExpired } from '../server/documents/service.js'
import { parseReading, readRider, type RiderReader } from '../server/riders/read.js'
import { appRouter } from '../server/routers/index.js'
import { ensureDefaultGrants } from '../server/seed.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { GUEST_EMAIL, GUEST_USER_ID, type Role } from '../shared/access.js'
import { MAX_ITEM_CHARS, MAX_RIDER_ITEMS } from '../shared/riders.js'

const createCaller = createCallerFactory(appRouter)
const url = process.env.DATABASE_URL
const guest: SessionUser = { id: GUEST_USER_ID, email: GUEST_EMAIL, name: 'Demo guest', twoFactorEnabled: false }

describe('rider rules, without a database', () => {
  it('encrypts a rider bound to its own id, apart from forms', () => {
    const id = randomUUID()
    const plain = Buffer.from('%PDF-1.7 made-up rider')
    const stored = encryptRiderFile(plain, id)
    expect(stored.includes(plain)).toBe(false)
    expect(decryptRiderFile(stored, id).equals(plain)).toBe(true)
    expect(() => decryptRiderFile(stored, randomUUID())).toThrow()
    // A form's file can't be passed off as a rider with the same id.
    expect(() => decryptRiderFile(encryptFile(plain, id), id)).toThrow()
  })

  it('the guest can’t open a rider', async () => {
    const db = new Proxy({} as Db, {
      get() {
        throw new Error('this test should not touch the database')
      },
    })
    await expect(createCaller({ db, user: guest }).riders.download({ id: randomUUID() })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
  })
})

describe('reading a rider’s checklist', () => {
  it('takes Claude’s answer as a checklist, trimmed and within limits', () => {
    const answer = {
      requirements: [
        { section: ' Hospitality ', text: ' Six bottles of still water ' },
        { section: '', text: 'A quiet room to warm up' },
        { section: 'Technical', text: '   ' },
        { section: 'Technical', text: 'x'.repeat(MAX_ITEM_CHARS + 50) },
      ],
    }
    const result = parseReading(JSON.stringify(answer))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.requirements).toEqual([
      { section: 'Hospitality', text: 'Six bottles of still water' },
      { section: 'General', text: 'A quiet room to warm up' },
      { section: 'Technical', text: 'x'.repeat(MAX_ITEM_CHARS) },
    ])
    const many = {
      requirements: Array.from({ length: MAX_RIDER_ITEMS + 20 }, (_, i) => ({ section: 'S', text: `${i}` })),
    }
    const capped = parseReading(JSON.stringify(many))
    expect(capped.ok && capped.requirements.length).toBe(MAX_RIDER_ITEMS)
  })

  it('turns down an answer that isn’t a checklist', () => {
    expect(parseReading('not json').ok).toBe(false)
    expect(parseReading(JSON.stringify({ items: [] })).ok).toBe(false)
  })
})

describe.skipIf(!url)('riders against Postgres', () => {
  const db = (url ? createDb(url) : null) as Db
  const tag = randomUUID().slice(0, 8)
  const staff = (name: string): SessionUser => ({
    id: `test-${randomUUID()}`,
    email: `${name}-${tag}@example.com`,
    name,
    twoFactorEnabled: true,
  })
  const cm = staff('cm')
  const finance = staff('finance')
  const asCm = () => createCaller({ db, user: cm })
  const asFinance = () => createCaller({ db, user: finance })
  const asConnector = () => createCaller({ db, user: cm, via: 'connector' })
  const people: string[] = []
  let seasonId = ''
  let productionId = ''
  let engagementId = ''
  let pdf: Buffer

  async function addUser(u: SessionUser, role: Role) {
    await db.insert(user).values({ id: u.id, email: u.email, name: u.name, twoFactorEnabled: true })
    await db.insert(userRole).values({ userId: u.id, role })
  }

  beforeAll(async () => {
    // No key in tests: nothing is ever sent to Claude.
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    await ensureDefaultGrants(db)
    await addUser(cm, 'company_manager')
    await addUser(finance, 'finance_manager')
    // Made-up content: never a real performer's rider.
    pdf = Buffer.from(await renderText('Sample rider', 'Dressing room: one private room.\nHospitality: still water.'))
    const s = await asCm().seasons.create({ name: `Riders ${tag}`, program: 'main_stage' })
    seasonId = s.id
    const p = await asCm().productions.create({
      seasonId,
      title: `Rider show ${tag}`,
      opening: '2031-05-01',
      closing: '2031-05-02',
    })
    productionId = p.id
    const e = await asCm().engagements.quickCreate({
      productionId,
      person: { kind: 'new', person: { legalName: `Riley Singer ${tag}`, preferredName: 'Riley' } },
      agent: { kind: 'none' },
      terms: { role: 'Headliner', contractType: 'non_union' },
      conflicts: [],
    })
    engagementId = e.id
    people.push(e.personId)
  })

  afterAll(async () => {
    const prods = db.select({ id: production.id }).from(production).where(eq(production.seasonId, seasonId))
    await db.delete(engagement).where(inArray(engagement.productionId, prods))
    await db.delete(production).where(eq(production.seasonId, seasonId))
    await db.delete(season).where(eq(season.id, seasonId))
    if (people.length) await db.delete(person).where(inArray(person.id, people))
    await db.delete(user).where(inArray(user.id, [cm.id, finance.id]))
    vi.unstubAllEnvs()
  })

  it('the Company Manager uploads a rider; it is stored encrypted and listed with its name', async () => {
    const base64 = pdf.toString('base64')
    await expect(asFinance().riders.upload({ engagementId, fileName: 'rider.pdf', base64 })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(
      asCm().riders.upload({ engagementId, fileName: 'notes.html', base64: Buffer.from('<html>').toString('base64') }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    const { id } = await asCm().riders.upload({ engagementId, fileName: `Riley rider ${tag}.pdf`, base64 })
    const [stored] = await db.select().from(rider).where(eq(rider.id, id))
    expect(stored!.data!.includes(pdf.subarray(0, 64))).toBe(false)
    expect(stored!.fileNameEnc).not.toContain('Riley')
    const list = await asFinance().riders.forProduction({ productionId })
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id, fileName: `Riley rider ${tag}.pdf`, hasFile: true, preferredName: 'Riley' })
    expect(JSON.stringify(list)).not.toContain(pdf.toString('base64').slice(0, 40))
  })

  it('a download gives back the same file and is logged; the connector can’t download', async () => {
    const [r] = await asCm().riders.forProduction({ productionId })
    const f = await asFinance().riders.download({ id: r!.id })
    expect(Buffer.from(f.base64, 'base64').equals(pdf)).toBe(true)
    expect(f.mime).toBe('application/pdf')
    const events = await db.select().from(auditEvent).where(eq(auditEvent.recordId, r!.id))
    expect(events.some((e) => e.action === 'download' && e.actorId === finance.id)).toBe(true)
    await expect(asConnector().riders.download({ id: r!.id })).rejects.toBeTruthy()
  })

  it('without an API key, a new rider waits for one and nothing is read', async () => {
    const [r] = await asCm().riders.forProduction({ productionId })
    expect(r!.checklistStatus).toBe('no_key')
    const { claudeReady, riders } = await asFinance().riders.checklists()
    expect(claudeReady).toBe(false)
    expect(riders.find((x) => x.id === r!.id)).toMatchObject({ checklistStatus: 'no_key', items: [] })
    await asCm().riders.read({ id: r!.id })
    const [again] = await asCm().riders.forProduction({ productionId })
    expect(again!.checklistStatus).toBe('no_key')
    await expect(asFinance().riders.read({ id: r!.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('a reading becomes a checklist, stored encrypted, that the Company Manager ticks off', async () => {
    const [r] = await asCm().riders.forProduction({ productionId })
    const seen: string[] = []
    const reader: RiderReader = async ({ bytes, mime }) => {
      seen.push(mime)
      expect(bytes.equals(pdf)).toBe(true)
      return {
        ok: true,
        requirements: [
          { section: 'Dressing room', text: 'One private room' },
          { section: 'Hospitality', text: 'Still water' },
        ],
      }
    }
    expect(await readRider(db, r!.id, { reader })).toBe('ready')
    expect(seen).toEqual(['application/pdf'])
    const stored = await db.select().from(riderItem).where(eq(riderItem.riderId, r!.id))
    expect(stored).toHaveLength(2)
    expect(stored.map((i) => i.contentEnc).join()).not.toContain('Still water')

    const { riders } = await asFinance().riders.checklists()
    const mine = riders.find((x) => x.id === r!.id)!
    expect(mine).toMatchObject({ checklistStatus: 'ready', productionId, fileName: `Riley rider ${tag}.pdf` })
    expect(mine.items.map((i) => [i.section, i.text, i.done])).toEqual([
      ['Dressing room', 'One private room', false],
      ['Hospitality', 'Still water', false],
    ])

    const item = mine.items[1]!
    await expect(asFinance().riders.setItemDone({ id: item.id, done: true })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await asCm().riders.setItemDone({ id: item.id, done: true })
    const after = (await asCm().riders.checklists()).riders.find((x) => x.id === r!.id)!
    expect(after.items.map((i) => i.done)).toEqual([false, true])
    const events = await db.select().from(auditEvent).where(eq(auditEvent.recordId, r!.id))
    expect(events.some((e) => e.recordType === 'rider_checklist' && e.actorId === cm.id)).toBe(true)
    expect(events.some((e) => e.recordType === 'rider_checklist' && e.via === 'system')).toBe(true)
  })

  it('a failed reading says why and keeps the last checklist; outages are retried', async () => {
    const [r] = await asCm().riders.forProduction({ productionId })
    const declined: RiderReader = async () => ({ ok: false, note: 'Claude declined to read this file.' })
    expect(await readRider(db, r!.id, { reader: declined })).toBe('failed')
    const [failed] = await asCm().riders.forProduction({ productionId })
    expect(failed).toMatchObject({ checklistStatus: 'failed', checklistNote: 'Claude declined to read this file.' })
    expect(await db.select().from(riderItem).where(eq(riderItem.riderId, r!.id))).toHaveLength(2)

    const down: RiderReader = async () => {
      throw new Error('overloaded')
    }
    await expect(readRider(db, r!.id, { reader: down })).rejects.toThrow('overloaded')
    await expect(readRider(db, r!.id, { reader: down, lastTry: true })).rejects.toThrow('overloaded')
    const [gaveUp] = await asCm().riders.forProduction({ productionId })
    expect(gaveUp!.checklistStatus).toBe('failed')
    expect(gaveUp!.checklistNote).toContain('couldn’t be reached')
  })

  it('the backstop deletes the file past the retention period and keeps the rider', async () => {
    const [r] = await asCm().riders.forProduction({ productionId })
    expect(await purgeExpired(db, new Date('2040-01-01T00:00:00Z'), true)).toBeGreaterThanOrEqual(1)
    const [after] = await asCm().riders.forProduction({ productionId })
    expect(after).toMatchObject({ id: r!.id, hasFile: false })
    await expect(asCm().riders.download({ id: r!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('deleting a rider removes it and logs it; Finance can’t', async () => {
    const [r] = await asCm().riders.forProduction({ productionId })
    await expect(asFinance().riders.remove({ id: r!.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await asCm().riders.remove({ id: r!.id })
    expect(await db.select().from(rider).where(eq(rider.id, r!.id))).toHaveLength(0)
    const events = await db.select().from(auditEvent).where(eq(auditEvent.recordId, r!.id))
    expect(events.some((e) => e.action === 'delete')).toBe(true)
    await expect(asCm().riders.remove({ id: r!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
