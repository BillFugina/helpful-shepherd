import { randomUUID } from 'node:crypto'
import { and, eq, inArray, like } from 'drizzle-orm'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { createDb, type Db } from '../server/db/client.js'
import { user, userRole, verification } from '../server/db/schema.js'
import { guestDemoClosed } from '../server/demo/guest.js'
import { resetEnvForTests } from '../server/env.js'
import { flightProvider } from '../server/flights/provider.js'
import { appMode, demoFeaturesOn } from '../server/mode.js'
import { addStaffLogin, holdsDemoData } from '../server/staff/add-staff.js'
import { SET_PASSWORD_PREFIX } from '../server/staff/set-password.js'

describe('app mode', () => {
  it('is the demo unless told otherwise', () => {
    expect(appMode({})).toBe('demo')
    expect(appMode({ APP_MODE: '' })).toBe('demo')
    expect(appMode({ APP_MODE: 'demo' })).toBe('demo')
    expect(demoFeaturesOn({})).toBe(true)
  })

  it('fails closed: anything else is production', () => {
    expect(appMode({ APP_MODE: 'production' })).toBe('production')
    expect(appMode({ APP_MODE: 'prod' })).toBe('production')
    expect(appMode({ APP_MODE: 'Demo' })).toBe('production')
    expect(demoFeaturesOn({ APP_MODE: 'production' })).toBe(false)
  })
})

describe('flight feed by mode', () => {
  it('uses the simulated feed only on the demo', () => {
    expect(flightProvider({}).name).toBe('simulated')
    expect(flightProvider({ APP_MODE: 'production' }).name).toBe('none')
    expect(flightProvider({ APP_MODE: 'production', FLIGHT_FEED: 'simulated' }).name).toBe('none')
  })

  it('has no demo clock and no status in production', async () => {
    const none = flightProvider({ APP_MODE: 'production' })
    expect(none.usesDemoClock).toBe(false)
    expect(
      await none.status({ flightNumber: 'AA123', date: '2027-01-01', from: 'JFK', to: 'RDU' } as never, new Date()),
    ).toBeNull()
  })

  it('uses AeroDataBox in either mode when it is set up', () => {
    const live = { FLIGHT_FEED: 'aerodatabox', AERODATABOX_API_KEY: 'k' }
    expect(flightProvider(live).name).toBe('aerodatabox')
    expect(flightProvider({ ...live, APP_MODE: 'production' }).name).toBe('aerodatabox')
  })
})

describe('guest demo in production', () => {
  const before = process.env.APP_MODE
  afterEach(() => {
    if (before === undefined) delete process.env.APP_MODE
    else process.env.APP_MODE = before
    resetEnvForTests()
  })

  it('is always off, without looking at the database', async () => {
    process.env.APP_MODE = 'production'
    resetEnvForTests()
    expect(await guestDemoClosed(null as unknown as Db)).toBe('off')
  })
})

const url = process.env.DATABASE_URL

describe.skipIf(!url)('adding staff logins against Postgres', () => {
  const db = (url ? createDb(url) : null) as Db
  const tag = randomUUID().slice(0, 8)
  const email = `staff-${tag}@theatre.test`
  const demoId = `test-${randomUUID()}`
  const made: string[] = []

  afterAll(async () => {
    const ids = [...made, demoId]
    await db.delete(verification).where(inArray(verification.value, ids))
    await db.delete(userRole).where(inArray(userRole.userId, ids))
    await db.delete(user).where(inArray(user.id, ids))
  })

  it('refuses demo addresses', async () => {
    await expect(addStaffLogin(db, { email: 'cm@example.com', name: 'X', role: 'company_manager' })).rejects.toThrow()
    await expect(addStaffLogin(db, { email: 'not-an-email', name: 'X', role: 'company_manager' })).rejects.toThrow()
  })

  it('creates a login with a role and no password, and a one-time link', async () => {
    const first = await addStaffLogin(db, { email: email.toUpperCase(), name: ' New Person ', role: 'company_manager' })
    made.push(first.userId)
    expect(first.status).toBe('created')
    expect(first.url).toMatch(/\/set-password\/[A-Za-z0-9_-]+$/)

    const [row] = await db.select().from(user).where(eq(user.id, first.userId))
    expect(row).toMatchObject({ email, name: 'New Person', emailVerified: true })
    const roles = await db.select().from(userRole).where(eq(userRole.userId, first.userId))
    expect(roles.map((r) => r.role)).toEqual(['company_manager'])

    // Only the token's hash is stored, never the token in the link.
    const token = first.url.split('/').pop()!
    const links = await db
      .select()
      .from(verification)
      .where(and(eq(verification.value, first.userId), like(verification.identifier, `${SET_PASSWORD_PREFIX}%`)))
    expect(links).toHaveLength(1)
    expect(links[0]!.identifier).not.toContain(token)

    // Running it again keeps the login and its role, and gives a fresh link.
    const again = await addStaffLogin(db, { email, name: 'Other', role: 'finance_manager' })
    expect(again).toMatchObject({ status: 'exists', userId: first.userId })
    expect(again.url).not.toBe(first.url)
    const rolesAfter = await db.select().from(userRole).where(eq(userRole.userId, first.userId))
    expect(rolesAfter.map((r) => r.role)).toEqual(['company_manager'])
  })

  it('sees demo logins as demo data', async () => {
    await db.insert(user).values({ id: demoId, email: `demo-${tag}@example.com`, name: 'Demo', emailVerified: true })
    expect(await holdsDemoData(db)).toBe(true)
  })
})
