import { TRPCError } from '@trpc/server'
import { and, asc, count, eq, gte, inArray, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { filterRecord, levelAtLeast, levelFor, type Grants } from '../../shared/access.js'
import {
  CONFLICT_FIELDS,
  createProductionInput,
  createSeasonInput,
  ENGAGEMENT_FIELDS,
  PRODUCTION_FIELDS,
  PRODUCTION_WRITE_FIELDS,
  SEASON_FIELDS,
  SPECIAL_EVENT_LABEL,
  type ImportantDateInput,
  type PerformanceInput,
  updateProductionInput,
  updateSeasonInput,
} from '../../shared/roster.js'
import type { Db } from '../db/client.js'
import {
  agent,
  conflict,
  engagement,
  importantDate,
  person,
  production,
  scheduledPerformance,
  season,
} from '../db/schema.js'
import { conflictRecord, engagementRecord, productionRecord, seasonRecord } from '../roster/records.js'
import { router, staffProcedure } from '../trpc.js'
import { auditChange, friendly, groupsOf, requireEdit, requireView, writtenKeys } from '../writes.js'
import { paperworkChanged } from '../reminders/announce.js'

async function seasonOrThrow(db: Db, id: string) {
  const [row] = await db.select().from(season).where(eq(season.id, id)).limit(1)
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'That season no longer exists.' })
  return row
}

/**
 * The dates a season covers: its productions' first and last dates when they
 * have any, otherwise the season's own optional dates.
 */
export function seasonSpan(
  row: { startsOn: string | null; endsOn: string | null },
  fromProductions?: { firstDate: string | null; lastDate: string | null },
): { firstDate: string | null; lastDate: string | null } {
  if (fromProductions?.firstDate) return { firstDate: fromProductions.firstDate, lastDate: fromProductions.lastDate }
  return { firstDate: row.startsOn, lastDate: row.endsOn }
}

/** A saved performance as the client sees it, times as "19:30". */
export interface PerformanceRow {
  id: string
  performsOn: string
  startsAt: string
  note: string | null
}

/** Each production's performances in order, keyed by production id. */
async function performancesFor(db: Db, productionIds: string[]): Promise<Map<string, PerformanceRow[]>> {
  const out = new Map<string, PerformanceRow[]>()
  if (!productionIds.length) return out
  const rows = await db
    .select()
    .from(scheduledPerformance)
    .where(inArray(scheduledPerformance.productionId, productionIds))
    .orderBy(asc(scheduledPerformance.performsOn), asc(scheduledPerformance.startsAt))
  for (const r of rows) {
    const list = out.get(r.productionId) ?? []
    list.push({ id: r.id, performsOn: r.performsOn, startsAt: r.startsAt.slice(0, 5), note: r.note })
    out.set(r.productionId, list)
  }
  return out
}

/** Replaces a production's performances with this list. */
async function replacePerformances(db: Db, productionId: string, list: PerformanceInput[]): Promise<void> {
  await db.delete(scheduledPerformance).where(eq(scheduledPerformance.productionId, productionId))
  if (list.length)
    await db
      .insert(scheduledPerformance)
      .values(list.map((p) => ({ productionId, performsOn: p.performsOn, startsAt: p.startsAt, note: p.note ?? null })))
}

/** A saved important date as the client sees it. */
export interface ImportantDateRow {
  id: string
  on: string
  item: string
  highlighted: boolean
}

/** Each production's important dates in order, keyed by production id. */
async function importantDatesFor(db: Db, productionIds: string[]): Promise<Map<string, ImportantDateRow[]>> {
  const out = new Map<string, ImportantDateRow[]>()
  if (!productionIds.length) return out
  const rows = await db
    .select()
    .from(importantDate)
    .where(inArray(importantDate.productionId, productionIds))
    .orderBy(asc(importantDate.onDate), asc(importantDate.position))
  for (const r of rows) {
    const list = out.get(r.productionId) ?? []
    list.push({ id: r.id, on: r.onDate, item: r.item, highlighted: r.highlighted })
    out.set(r.productionId, list)
  }
  return out
}

/** Replaces a production's important dates with this list, keeping its order within each day. */
async function replaceImportantDates(db: Db, productionId: string, list: ImportantDateInput[]): Promise<void> {
  await db.delete(importantDate).where(eq(importantDate.productionId, productionId))
  if (list.length)
    await db.insert(importantDate).values(
      list.map((d, position) => ({
        productionId,
        onDate: d.on,
        item: d.item,
        highlighted: d.highlighted ?? false,
        position,
      })),
    )
}

/**
 * Each production as its home page shows it: its people with their role and
 * where they are in the pipeline, its performances and its important dates.
 * Fields the role can't see are left out.
 */
async function productionCards(db: Db, grants: Grants, productions: (typeof production.$inferSelect)[]) {
  const productionIds = productions.map((p) => p.id)
  const rows = productionIds.length
    ? await db
        .select({
          engagement,
          legalName: person.legalName,
          preferredName: person.preferredName,
          agentName: agent.name,
        })
        .from(engagement)
        .innerJoin(person, eq(person.id, engagement.personId))
        .leftJoin(agent, eq(agent.id, engagement.agentId))
        .where(inArray(engagement.productionId, productionIds))
        .orderBy(asc(person.legalName))
    : []
  const engagementIds = rows.map((r) => r.engagement.id)
  const conflictCounts = engagementIds.length
    ? await db
        .select({ engagementId: conflict.engagementId, n: count() })
        .from(conflict)
        .where(inArray(conflict.engagementId, engagementIds))
        .groupBy(conflict.engagementId)
    : []
  const conflictsBy = new Map(conflictCounts.map((c) => [c.engagementId, c.n]))
  const seesContact = levelAtLeast(levelFor(grants, 'contact'), 'view')
  const performances = await performancesFor(db, productionIds)
  const importantDates = await importantDatesFor(db, productionIds)
  return productions.map((p) => ({
    ...filterRecord(productionRecord(p), PRODUCTION_FIELDS, grants),
    performances: performances.get(p.id) ?? [],
    importantDates: importantDates.get(p.id) ?? [],
    engagements: rows
      .filter((r) => r.engagement.productionId === p.id)
      .map((r) => ({
        ...filterRecord(engagementRecord(r.engagement), ENGAGEMENT_FIELDS, grants),
        // The person's name is General; the agent's name is Contact.
        person: { id: r.engagement.personId, legalName: r.legalName, preferredName: r.preferredName },
        agentName: seesContact ? r.agentName : undefined,
        conflictCount: conflictsBy.get(r.engagement.id) ?? 0,
      })),
  }))
}

export const seasonsRouter = router({
  list: staffProcedure.query(async ({ ctx }) => {
    requireView(ctx.grants, 'general')
    const rows = await ctx.db.select().from(season)
    const counts = await ctx.db
      .select({
        seasonId: production.seasonId,
        productions: count(sql`distinct ${production.id}`),
        people: count(engagement.id),
        // The season's span, from its productions' own dates.
        firstDate: sql<
          string | null
        >`min(least(${production.rehearsalStart}, ${production.techStart}, ${production.opening}, ${production.closing}))::text`,
        lastDate: sql<
          string | null
        >`max(greatest(${production.rehearsalStart}, ${production.techStart}, ${production.opening}, ${production.closing}))::text`,
      })
      .from(production)
      .leftJoin(engagement, eq(engagement.productionId, production.id))
      .groupBy(production.seasonId)
    const bySeason = new Map(counts.map((c) => [c.seasonId, c]))
    const listed = rows.map((row) => {
      const c = bySeason.get(row.id)
      return {
        ...filterRecord(seasonRecord(row), SEASON_FIELDS, ctx.grants),
        ...seasonSpan(row, c),
        productionCount: c?.productions ?? 0,
        engagementCount: c?.people ?? 0,
      }
    })
    // Newest first; a season with no dates at all goes last.
    return listed.sort((a, b) => (b.firstDate ?? '').localeCompare(a.firstDate ?? ''))
  }),

  create: staffProcedure.input(createSeasonInput).mutation(async ({ ctx, input }) => {
    const keys = writtenKeys(input, SEASON_FIELDS)
    requireEdit(ctx.grants, groupsOf(keys, SEASON_FIELDS))
    return friendly(() =>
      ctx.db.transaction(async (tx) => {
        const [row] = await tx.insert(season).values(input).returning({ id: season.id })
        await auditChange(tx, ctx.user, {
          action: 'create',
          recordType: 'season',
          recordId: row!.id,
          keys,
          fields: SEASON_FIELDS,
        })
        return { id: row!.id }
      }),
    )
  }),

  update: staffProcedure.input(updateSeasonInput).mutation(async ({ ctx, input }) => {
    const { id, ...changes } = input
    const keys = writtenKeys(changes, SEASON_FIELDS)
    requireEdit(ctx.grants, groupsOf(keys, SEASON_FIELDS))
    if (!keys.length) return { id }
    return friendly(() =>
      ctx.db.transaction(async (tx) => {
        await seasonOrThrow(tx, id)
        await tx.update(season).set(changes).where(eq(season.id, id))
        await auditChange(tx, ctx.user, {
          action: 'update',
          recordType: 'season',
          recordId: id,
          keys,
          fields: SEASON_FIELDS,
        })
        return { id }
      }),
    )
  }),

  /**
   * Deletes a season and its productions, with their performances, important
   * dates and import drafts. Refused while anyone is on one of its
   * productions, so nobody's deal, contract or forms go by accident.
   */
  remove: staffProcedure.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    requireEdit(ctx.grants, ['general'])
    const removed = await friendly(() =>
      ctx.db.transaction(async (tx) => {
        await seasonOrThrow(tx, input.id)
        const prods = await tx.select({ id: production.id }).from(production).where(eq(production.seasonId, input.id))
        const productionIds = prods.map((p) => p.id)
        if (productionIds.length) {
          const [people] = await tx
            .select({ n: count() })
            .from(engagement)
            .where(inArray(engagement.productionId, productionIds))
          if (people && people.n > 0) {
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: `${people.n === 1 ? '1 person is' : `${people.n} people are`} on this season's productions. Take them off first, then delete the season.`,
            })
          }
          await tx.delete(production).where(eq(production.seasonId, input.id))
          for (const id of productionIds)
            await auditChange(tx, ctx.user, {
              action: 'delete',
              recordType: 'production',
              recordId: id,
              keys: [],
              fields: PRODUCTION_WRITE_FIELDS,
              detail: { seasonId: input.id },
            })
        }
        await tx.delete(season).where(eq(season.id, input.id))
        await auditChange(tx, ctx.user, {
          action: 'delete',
          recordType: 'season',
          recordId: input.id,
          keys: [],
          fields: SEASON_FIELDS,
        })
        return { id: input.id, productionIds }
      }),
    )
    // Cancels any paperwork reminder still waiting on a deleted production.
    if (removed.productionIds.length) await paperworkChanged(removed.productionIds)
    return { id: removed.id, productions: removed.productionIds.length }
  }),


  /**
   * The season at a glance: every production with its people, their role and
   * where they are in the pipeline. Fields the role can't see are left out.
   */
  dashboard: staffProcedure.input(z.object({ id: z.uuid() })).query(async ({ ctx, input }) => {
    requireView(ctx.grants, 'general')
    const s = await seasonOrThrow(ctx.db, input.id)
    const productions = await ctx.db
      .select()
      .from(production)
      .where(eq(production.seasonId, s.id))
      .orderBy(sql`${production.rehearsalStart} asc nulls last`, asc(production.title))
    const dated = productions.flatMap((p) =>
      [p.rehearsalStart, p.techStart, p.opening, p.closing].filter((d): d is string => !!d),
    )
    return {
      season: {
        ...filterRecord(seasonRecord(s), SEASON_FIELDS, ctx.grants),
        ...seasonSpan(
          s,
          dated.length
            ? { firstDate: dated.reduce((a, b) => (a < b ? a : b)), lastDate: dated.reduce((a, b) => (a > b ? a : b)) }
            : undefined,
        ),
      },
      productions: await productionCards(ctx.db, ctx.grants, productions),
    }
  }),

  /**
   * Special events: productions in no season, newest first, each shown the way
   * a season's page shows its productions.
   */
  events: staffProcedure.query(async ({ ctx }) => {
    requireView(ctx.grants, 'general')
    const productions = await ctx.db
      .select()
      .from(production)
      .where(isNull(production.seasonId))
      .orderBy(
        // An event with no dates yet was most likely just added, so it comes first.
        sql`least(${production.rehearsalStart}, ${production.techStart}, ${production.opening}, ${production.closing}) desc nulls first`,
        asc(production.title),
      )
    return { productions: await productionCards(ctx.db, ctx.grants, productions) }
  }),
})

export const productionsRouter = router({
  /** Every production, newest season first and special events last, with its season's name. */
  list: staffProcedure.query(async ({ ctx }) => {
    requireView(ctx.grants, 'general')
    const rows = await ctx.db
      .select({ production, seasonName: season.name, seasonStartsOn: season.startsOn })
      .from(production)
      .leftJoin(season, eq(season.id, production.seasonId))
      .orderBy(
        // Newest season first, by its earliest production date (as seasons.list does), else its stored start.
        sql`coalesce((select min(least(p2.rehearsal_start, p2.tech_start, p2.opening, p2.closing)) from production p2 where p2.season_id = ${season.id}), ${season.startsOn}) desc nulls last`,
        asc(season.name),
        sql`${production.rehearsalStart} asc nulls last`,
        asc(production.title),
      )
    return rows.map((r) => ({
      ...filterRecord(productionRecord(r.production), PRODUCTION_FIELDS, ctx.grants),
      seasonName: r.seasonName ?? SPECIAL_EVENT_LABEL,
    }))
  }),

  /**
   * Everyone's conflicts on one production, soonest first. With `from`, only
   * conflicts that haven't ended before that date.
   */
  conflicts: staffProcedure
    .input(z.object({ id: z.uuid(), from: z.iso.date().optional() }))
    .query(async ({ ctx, input }) => {
      requireView(ctx.grants, 'general')
      const rows = await ctx.db
        .select({
          conflict,
          role: engagement.role,
          personId: person.id,
          legalName: person.legalName,
          preferredName: person.preferredName,
        })
        .from(conflict)
        .innerJoin(engagement, eq(engagement.id, conflict.engagementId))
        .innerJoin(person, eq(person.id, engagement.personId))
        .where(and(eq(engagement.productionId, input.id), input.from ? gte(conflict.endsOn, input.from) : undefined))
        .orderBy(asc(conflict.startsOn), asc(person.legalName))
      return rows.map((r) => ({
        ...filterRecord(conflictRecord(r.conflict), CONFLICT_FIELDS, ctx.grants),
        role: r.role,
        person: { id: r.personId, legalName: r.legalName, preferredName: r.preferredName },
      }))
    }),

  get: staffProcedure.input(z.object({ id: z.uuid() })).query(async ({ ctx, input }) => {
    requireView(ctx.grants, 'general')
    const [row] = await ctx.db
      .select({ production, seasonName: season.name })
      .from(production)
      .leftJoin(season, eq(season.id, production.seasonId))
      .where(eq(production.id, input.id))
      .limit(1)
    if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'That production no longer exists.' })
    const performances = await performancesFor(ctx.db, [row.production.id])
    const importantDates = await importantDatesFor(ctx.db, [row.production.id])
    return {
      ...filterRecord(productionRecord(row.production), PRODUCTION_FIELDS, ctx.grants),
      performances: performances.get(row.production.id) ?? [],
      importantDates: importantDates.get(row.production.id) ?? [],
      seasonName: row.seasonName ?? SPECIAL_EVENT_LABEL,
    }
  }),

  create: staffProcedure.input(createProductionInput).mutation(async ({ ctx, input }) => {
    const keys = writtenKeys(input, PRODUCTION_WRITE_FIELDS)
    requireEdit(ctx.grants, groupsOf(keys, PRODUCTION_WRITE_FIELDS))
    const { performances, importantDates, ...columns } = input
    const created = await friendly(() =>
      ctx.db.transaction(async (tx) => {
        if (input.seasonId) await seasonOrThrow(tx, input.seasonId)
        const [row] = await tx.insert(production).values(columns).returning({ id: production.id })
        if (performances) await replacePerformances(tx, row!.id, performances)
        if (importantDates) await replaceImportantDates(tx, row!.id, importantDates)
        await auditChange(tx, ctx.user, {
          action: 'create',
          recordType: 'production',
          recordId: row!.id,
          keys,
          fields: PRODUCTION_WRITE_FIELDS,
          detail: { seasonId: input.seasonId },
        })
        return { id: row!.id }
      }),
    )
    if (input.rehearsalStart) await paperworkChanged([created.id])
    return created
  }),

  update: staffProcedure.input(updateProductionInput).mutation(async ({ ctx, input }) => {
    const { id, performances, importantDates, ...changes } = input
    const keys = writtenKeys({ ...changes, performances, importantDates }, PRODUCTION_WRITE_FIELDS)
    requireEdit(ctx.grants, groupsOf(keys, PRODUCTION_WRITE_FIELDS))
    if (!keys.length) return { id }
    const saved = await friendly(() =>
      ctx.db.transaction(async (tx) => {
        // updated_at is set explicitly so a save that only changes a list still has a column to set.
        const [updated] = await tx
          .update(production)
          .set({ ...changes, updatedAt: new Date() })
          .where(eq(production.id, id))
          .returning({ id: production.id })
        if (!updated) throw new TRPCError({ code: 'NOT_FOUND', message: 'That production no longer exists.' })
        if (performances) await replacePerformances(tx, id, performances)
        if (importantDates) await replaceImportantDates(tx, id, importantDates)
        await auditChange(tx, ctx.user, {
          action: 'update',
          recordType: 'production',
          recordId: id,
          keys,
          fields: PRODUCTION_WRITE_FIELDS,
        })
        return { id }
      }),
    )
    // A new first-rehearsal date moves the paperwork reminder.
    if ('rehearsalStart' in changes) await paperworkChanged([id])
    return saved
  }),

  /**
   * Deletes a production, with its performances and important dates, once
   * nobody is on it. The Special events page uses it to delete an event.
   */
  remove: staffProcedure.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    requireEdit(ctx.grants, ['general'])
    const removed = await friendly(() =>
      ctx.db.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: production.id, seasonId: production.seasonId })
          .from(production)
          .where(eq(production.id, input.id))
          .limit(1)
        if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'That production no longer exists.' })
        const [people] = await tx.select({ n: count() }).from(engagement).where(eq(engagement.productionId, row.id))
        if (people && people.n > 0) {
          throw new TRPCError({
            code: 'PRECONDITION_FAILED',
            message: `${people.n === 1 ? '1 person is' : `${people.n} people are`} on it. Take them off first, then delete it.`,
          })
        }
        await tx.delete(production).where(eq(production.id, row.id))
        await auditChange(tx, ctx.user, {
          action: 'delete',
          recordType: 'production',
          recordId: row.id,
          keys: [],
          fields: PRODUCTION_WRITE_FIELDS,
          detail: { seasonId: row.seasonId },
        })
        return { id: row.id, seasonId: row.seasonId }
      }),
    )
    // Cancels any paperwork reminder still waiting on it.
    await paperworkChanged([removed.id])
    return removed
  }),
})
