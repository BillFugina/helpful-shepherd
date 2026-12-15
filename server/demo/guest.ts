import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint, formCsrfMiddleware } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { and, count, eq, gt, lt, sql } from 'drizzle-orm'
import { GUEST_EMAIL, GUEST_SESSION_SECONDS, GUEST_USER_ID } from '../../shared/access.js'
import type { Db } from '../db/client.js'
import {
  agent,
  contract,
  contractTemplate,
  document,
  documentFile,
  engagement,
  engagementDraft,
  housingUnit,
  organization,
  person,
  production,
  rider,
  season,
  session,
  user,
} from '../db/schema.js'
import { env } from '../env.js'
import { demoFeaturesOn } from '../mode.js'
import { DEMO_ORGANIZATION } from './organization.js'

/** The sign-in path, under /api/auth. */
export const GUEST_SIGN_IN_PATH = '/demo/guest'

/**
 * Better Auth paths a guest session may use. Everything else that reads the
 * session (list or revoke sessions, update the account, start two-factor,
 * connect an app) is refused for the guest, because the account is shared by
 * every visitor. Sign-in paths stay open so a staff member can sign in over a
 * leftover guest session.
 */
export const GUEST_AUTH_PATHS: ReadonlySet<string> = new Set([
  '/get-session',
  '/sign-out',
  GUEST_SIGN_IN_PATH,
  '/sign-in/email',
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
])

/** Past this many live guest sessions, new visitors are asked to come back later. Keeps a free tier safe. */
export const MAX_GUEST_SESSIONS = 1000

// The demo theatre details, column for column, for the check below.
const o = DEMO_ORGANIZATION
const organizationColumns = sql.join(
  [
    organization.name,
    organization.street,
    organization.cityStateZip,
    organization.phone,
    organization.email,
    organization.signerName,
    organization.ein,
    organization.unemploymentNumber,
    organization.equityEmployerAgreement,
  ],
  sql`, `,
)
const demoValues = sql.join(
  [
    o.name,
    o.street,
    o.cityStateZip,
    o.phone,
    o.email,
    o.signerName,
    o.ein,
    o.unemploymentNumber,
    o.equityEmployerAgreement,
  ].map((v) => sql`${v}::text`),
  sql`, `,
)

/**
 * Why the guest demo is closed right now, or null when it's open.
 *
 * - off: this is a production deployment (APP_MODE=production), or an
 *   operator set DEMO_GUEST=off.
 * - real_data: the database holds a record that isn't fake demo data. Guests
 *   read with the same queries staff use, so the demo only runs on a database
 *   of demo records. Any record without the is_demo flag closes it, and so
 *   does any connector draft, because a draft keeps a pasted email, any
 *   theatre details other than the demo's (they hold the employer's EIN),
 *   and any uploaded form at all (the demo seeds statuses, never files), so a
 *   real W-4 sent through an upload link closes it until the file is gone.
 *
 * Checked when a guest signs in and again on every guest request, so turning
 * the demo off, or adding real data, takes effect at once for every open
 * guest session.
 */
export async function guestDemoClosed(db: Db): Promise<'off' | 'real_data' | null> {
  if (!demoFeaturesOn() || env().DEMO_GUEST === 'off') return 'off'
  return (await holdsRealData(db)) ? 'real_data' : null
}

/**
 * True when the database holds anything that isn't fake demo data (see
 * guestDemoClosed). The demo seed refuses such a database too.
 */
export async function holdsRealData(db: Db): Promise<boolean> {
  const result = (await db.execute(sql`select (
    exists (select 1 from ${person} where ${person.isDemo} = false)
    or exists (select 1 from ${season} where ${season.isDemo} = false)
    or exists (select 1 from ${production} where ${production.isDemo} = false)
    or exists (select 1 from ${agent} where ${agent.isDemo} = false)
    or exists (select 1 from ${engagement} where ${engagement.isDemo} = false)
    or exists (select 1 from ${housingUnit} where ${housingUnit.isDemo} = false)
    or exists (select 1 from ${contractTemplate} where ${contractTemplate.isDemo} = false)
    or exists (select 1 from ${contract} where ${contract.isDemo} = false)
    or exists (select 1 from ${engagementDraft})
    or exists (select 1 from ${document} where ${document.isDemo} = false)
    or exists (select 1 from ${documentFile})
    or exists (select 1 from ${rider} where ${rider.isDemo} = false or ${rider.data} is not null)
    or exists (select 1 from ${organization} where row(${organizationColumns}) is distinct from row(${demoValues}))
  ) as real`)) as unknown as { rows: { real: boolean }[] }
  return Boolean(result.rows[0]?.real)
}

/** Creates the shared guest account if it isn't there yet. No password, no role row, two-factor off. */
export async function ensureGuestUser(db: Db): Promise<void> {
  await db
    .insert(user)
    .values({ id: GUEST_USER_ID, email: GUEST_EMAIL, name: 'Demo guest', emailVerified: false })
    .onConflictDoNothing()
}

/**
 * "Try the demo": signs the visitor in as the shared guest account, with no
 * password and no second factor, for GUEST_SESSION_SECONDS. The session
 * isn't refreshed (it's a "don't remember me" session), the path is rate
 * limited per IP (auth.ts), and the number of live guest sessions is capped.
 * What the guest can do once signed in is decided on the server: read-only,
 * fixed grants (trpc.ts, shared/access.ts).
 */
export function demoGuest(options: { db: () => Db }) {
  return {
    id: 'demo-guest',
    endpoints: {
      signInDemoGuest: createAuthEndpoint(
        GUEST_SIGN_IN_PATH,
        { method: 'POST', use: [formCsrfMiddleware] },
        async (ctx) => {
          const db = options.db()
          const closed = await guestDemoClosed(db)
          if (closed === 'off') throw new APIError('NOT_FOUND', { message: 'The guest demo is turned off.' })
          if (closed) throw new APIError('SERVICE_UNAVAILABLE', { message: 'The demo is closed right now.' })
          const now = new Date()
          await ensureGuestUser(db)
          // Housekeeping: guest sessions that ran out are never used again.
          await db.delete(session).where(and(eq(session.userId, GUEST_USER_ID), lt(session.expiresAt, now)))
          const [live] = await db
            .select({ n: count() })
            .from(session)
            .where(and(eq(session.userId, GUEST_USER_ID), gt(session.expiresAt, now)))
          if ((live?.n ?? 0) >= MAX_GUEST_SESSIONS) {
            throw new APIError('SERVICE_UNAVAILABLE', { message: 'The demo is busy right now. Try again later.' })
          }
          const guest = await ctx.context.internalAdapter.findUserById(GUEST_USER_ID)
          if (!guest) throw new APIError('INTERNAL_SERVER_ERROR', { message: 'The guest account is missing.' })
          // overrideAll so our expiry wins over the one-day "don't remember me" default.
          const created = await ctx.context.internalAdapter.createSession(
            GUEST_USER_ID,
            true,
            { expiresAt: new Date(now.getTime() + GUEST_SESSION_SECONDS * 1000) },
            true,
          )
          if (!created) throw new APIError('INTERNAL_SERVER_ERROR', { message: 'Could not start the demo.' })
          await setSessionCookie(ctx, { session: created, user: guest }, true)
          return ctx.json({ ok: true, expiresAt: created.expiresAt })
        },
      ),
    },
  } satisfies BetterAuthPlugin
}
