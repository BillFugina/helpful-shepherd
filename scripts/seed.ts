/**
 * Seeds a demo database: the default grants, two demo staff logins and a
 * clearly fake roster (people, agents, a season, productions, engagements).
 * Safe to run again; it replaces only demo rows. Refuses a production
 * database (APP_MODE=production, stamped by npm run staff:add, or holding any
 * real records).
 *
 *   npm run db:seed
 *
 * Env (see .env.example): DATABASE_URL, FIELD_ENCRYPTION_KEY, and optionally
 * SEED_CM_EMAIL, SEED_FINANCE_EMAIL and SEED_DEMO_PASSWORD. Without a password,
 * one is generated and printed once.
 */
import { randomBytes } from 'node:crypto'
import { createDb } from '../server/db/client.js'
import { holdsRealData } from '../server/demo/guest.js'
import { appMode } from '../server/mode.js'
import { ensureDefaultGrants, reseedDemo, upsertStaff } from '../server/seed.js'
import { isMarkedProduction } from '../server/staff/add-staff.js'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('[seed] DATABASE_URL is required.')
  process.exit(1)
}
// Demo data and demo logins never go into a production database.
if (appMode() === 'production') {
  console.error('[seed] APP_MODE is production. The demo seed only runs against the demo database.')
  process.exit(1)
}
const db = createDb(url)
if (await isMarkedProduction(db)) {
  console.error('[seed] This is a production database (set up with npm run staff:add). Refusing to add demo data.')
  process.exit(1)
}
if (await holdsRealData(db)) {
  console.error('[seed] This database holds records that are not demo data. Refusing to add demo data.')
  process.exit(1)
}

const generated = !process.env.SEED_DEMO_PASSWORD
const password = process.env.SEED_DEMO_PASSWORD ?? randomBytes(12).toString('base64url')
if (password.length < 12) {
  console.error('[seed] SEED_DEMO_PASSWORD must be at least 12 characters.')
  process.exit(1)
}

const staff = [
  {
    email: process.env.SEED_CM_EMAIL ?? 'company.manager@example.com',
    name: 'Demo Company Manager',
    role: 'company_manager' as const,
  },
  {
    email: process.env.SEED_FINANCE_EMAIL ?? 'finance@example.com',
    name: 'Demo Finance Manager',
    role: 'finance_manager' as const,
  },
]

const grants = await ensureDefaultGrants(db)
console.info(`[seed] default grants: ${grants.length ? grants.join(', ') : 'already set, left as they are'}`)
for (const s of staff) {
  console.info(`[seed] ${s.role}: ${s.email} (${await upsertStaff(db, s, password)})`)
}
const counts = await reseedDemo(db)
console.info(
  `[seed] demo roster: ${counts.people} people, ${counts.agents} agents, ${counts.productions} productions, ${counts.engagements} engagements, ${counts.conflicts} conflicts, ${counts.contracts} contracts, ${counts.documents} document statuses`,
)
console.info(
  `[seed] demo travel: ${counts.flights} flights, ${counts.cars} rental cars, ${counts.housingUnits} places with ${counts.rooms} rooms, ${counts.stays} stays`,
)
if (generated) {
  console.info(`[seed] demo password (shown once, not stored anywhere): ${password}`)
}
console.info('[seed] each login sets up two-factor on first sign-in.')
process.exit(0)
