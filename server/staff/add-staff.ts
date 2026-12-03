import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { GUEST_USER_ID, isGuestUserId, type Role } from '../../shared/access.js'
import { recordAudit } from '../audit.js'
import type { Db } from '../db/client.js'
import {
  agent,
  auditEvent,
  contract,
  contractTemplate,
  document,
  engagement,
  housingUnit,
  person,
  production,
  season,
  user,
  userRole,
} from '../db/schema.js'
import { DEMO_ORGANIZATION } from '../demo/organization.js'
import { saveSetPasswordLink } from './set-password.js'

/**
 * Production databases are stamped in the audit log (which refuses updates
 * and deletes), so the demo seed can refuse them even when the person running
 * it forgot APP_MODE. Written by the add-staff script on its first run.
 */
export const PRODUCTION_MARK = { recordType: 'app_mode', recordId: 'production' } as const

export async function isMarkedProduction(db: Db): Promise<boolean> {
  const [row] = await db
    .select({ id: auditEvent.id })
    .from(auditEvent)
    .where(
      and(eq(auditEvent.recordType, PRODUCTION_MARK.recordType), eq(auditEvent.recordId, PRODUCTION_MARK.recordId)),
    )
    .limit(1)
  return Boolean(row)
}

export async function markProduction(db: Db): Promise<void> {
  if (await isMarkedProduction(db)) return
  await recordAudit(db, { actorId: null, action: 'create', via: 'system', ...PRODUCTION_MARK })
}

/** True when the database holds any demo record, or the demo staff logins. */
export async function holdsDemoData(db: Db): Promise<boolean> {
  const result = (await db.execute(sql`select (
    exists (select 1 from ${person} where ${person.isDemo})
    or exists (select 1 from ${season} where ${season.isDemo})
    or exists (select 1 from ${production} where ${production.isDemo})
    or exists (select 1 from ${agent} where ${agent.isDemo})
    or exists (select 1 from ${engagement} where ${engagement.isDemo})
    or exists (select 1 from ${housingUnit} where ${housingUnit.isDemo})
    or exists (select 1 from ${contractTemplate} where ${contractTemplate.isDemo})
    or exists (select 1 from ${contract} where ${contract.isDemo})
    or exists (select 1 from ${document} where ${document.isDemo})
    or exists (select 1 from ${user} where lower(${user.email}) like '%@example.com' or ${user.id} = ${GUEST_USER_ID})
  ) as demo`)) as unknown as { rows: { demo: boolean }[] }
  return Boolean(result.rows[0]?.demo)
}

export interface NewStaff {
  email: string
  name: string
  role: Role
}

export type AddStaffResult = { status: 'created' | 'exists'; userId: string; url: string }

/**
 * Creates a staff login with no password (or finds the existing one) and
 * returns a one-time set-password link for it, good for an hour. The person
 * opens the link, picks a password, then has to set up two-factor sign-in
 * before the app shows them anything. An existing login keeps its role,
 * password and two-factor; the link only lets them set a new password.
 */
export async function addStaffLogin(db: Db, staff: NewStaff): Promise<AddStaffResult> {
  const email = staff.email.trim().toLowerCase()
  if (!email.includes('@') || email.endsWith('@example.com') || email === DEMO_ORGANIZATION.email) {
    throw new Error('Give the person’s real email address.')
  }
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: user.id, role: userRole.role })
      .from(user)
      .leftJoin(userRole, eq(userRole.userId, user.id))
      .where(eq(sql`lower(${user.email})`, email))
      .limit(1)
    if (existing && isGuestUserId(existing.id)) throw new Error('That is the demo guest account.')
    let userId = existing?.id
    let status: AddStaffResult['status'] = 'exists'
    if (!userId) {
      userId = randomUUID()
      status = 'created'
      await tx.insert(user).values({ id: userId, email, name: staff.name.trim(), emailVerified: true })
      await tx.insert(userRole).values({ userId, role: staff.role })
      await recordAudit(tx, {
        actorId: null,
        action: 'role_change',
        recordType: 'user',
        recordId: userId,
        via: 'system',
        detail: { role: staff.role, by: 'add-staff script' },
      })
    } else if (!existing!.role) {
      await tx.insert(userRole).values({ userId, role: staff.role })
      await recordAudit(tx, {
        actorId: null,
        action: 'role_change',
        recordType: 'user',
        recordId: userId,
        via: 'system',
        detail: { role: staff.role, by: 'add-staff script' },
      })
    }
    const url = await saveSetPasswordLink(tx, userId)
    await recordAudit(tx, {
      actorId: null,
      action: 'send',
      recordType: 'set_password_link',
      recordId: userId,
      via: 'system',
      detail: { delivery: 'printed' },
    })
    return { status, userId, url }
  })
}
