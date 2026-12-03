/**
 * Adds a staff login to a production database and prints a one-time link
 * for that person to set their password. They then set up two-factor sign-in
 * before the app shows them anything.
 *
 *   npm run staff:add -- --email ash@example.org --name "Ash Allen" --role company_manager
 *
 * Roles: company_manager or finance_manager. Run it with the production
 * deployment's settings: APP_MODE=production, DATABASE_URL (the production
 * database), BETTER_AUTH_SECRET, and BETTER_AUTH_URL (the production address,
 * e.g. https://tr.billfugina.com) so the link points at the right site.
 *
 * Production only: it refuses a database that holds demo data, and on its
 * first run stamps the database as production (in the audit log), after which
 * `npm run db:seed` refuses it. It also gives each role the default grants if
 * it has none. The link works once, for an hour; it is shown here and nowhere
 * else, so send it to the person yourself. Run the script again for a fresh
 * link if it runs out.
 */
import { parseArgs } from 'node:util'
import { ROLES, type Role } from '../shared/access.js'
import { createDb } from '../server/db/client.js'
import { appMode } from '../server/mode.js'
import { ensureDefaultGrants } from '../server/seed.js'
import { addStaffLogin, holdsDemoData, markProduction } from '../server/staff/add-staff.js'

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string' },
    role: { type: 'string', default: 'company_manager' },
  },
})

function fail(message: string): never {
  console.error(`[add-staff] ${message}`)
  process.exit(1)
}

if (appMode() !== 'production') fail('Set APP_MODE=production. This script is for the production deployment only.')
const url = process.env.DATABASE_URL
if (!url) fail('DATABASE_URL is required (the production database).')
if (!process.env.BETTER_AUTH_URL) fail('BETTER_AUTH_URL is required, e.g. https://tr.billfugina.com.')
if (!process.env.BETTER_AUTH_SECRET) fail('BETTER_AUTH_SECRET is required (the production one).')
if (!values.email || !values.name) fail('Give --email and --name.')
if (!(ROLES as readonly string[]).includes(values.role)) fail(`--role must be one of: ${ROLES.join(', ')}.`)

const db = createDb(url)
if (await holdsDemoData(db)) {
  fail('This database holds demo data. Use a fresh production database; the demo uses npm run db:seed.')
}
await markProduction(db)
const grants = await ensureDefaultGrants(db)
if (grants.length) console.info(`[add-staff] default grants set for: ${grants.join(', ')}`)
const result = await addStaffLogin(db, { email: values.email, name: values.name, role: values.role as Role })
console.info(`[add-staff] ${values.email}: ${result.status === 'created' ? 'login created' : 'login already there'}`)
console.info('[add-staff] one-time link to set the password (works once, for the next hour):')
console.info(result.url)
process.exit(0)
