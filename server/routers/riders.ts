import { randomUUID } from 'node:crypto'
import { TRPCError } from '@trpc/server'
import { and, asc, count, eq, isNotNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { isGuestUserId } from '../../shared/access.js'
import {
  MAX_RIDERS_HELD,
  riderItemRef,
  riderRef,
  uploadRiderInput,
  type ChecklistStatus,
  type RiderRequirement,
} from '../../shared/riders.js'
import { recordAudit } from '../audit.js'
import { decryptField, encryptField, fieldKey } from '../crypto/fields.js'
import type { Db } from '../db/client.js'
import { engagement, person, production, rider, riderItem, season } from '../db/schema.js'
import { decryptRiderFile, encryptRiderFile, RIDER_FILE_NAME_AAD } from '../documents/service.js'
import { anthropicConfigured, RIDER_ITEM_AAD, startReading } from '../riders/read.js'
import { router, staffProcedure } from '../trpc.js'
import { friendly, requireEdit, requireView } from '../writes.js'
import { decodeFile } from './documents.js'

const RIDER_GONE = 'That rider no longer exists.'

/** The rider and whose it is. Never the file. */
async function riderOrThrow(db: Db, id: string) {
  const [row] = await db
    .select({
      id: rider.id,
      engagementId: rider.engagementId,
      mime: rider.mime,
      fileNameEnc: rider.fileNameEnc,
      personId: engagement.personId,
    })
    .from(rider)
    .innerJoin(engagement, eq(engagement.id, rider.engagementId))
    .where(eq(rider.id, id))
    .limit(1)
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: RIDER_GONE })
  return row
}

export const ridersRouter = router({
  /** The riders on one production, with who each is for. The files stay on the server. */
  forProduction: staffProcedure.input(z.object({ productionId: z.uuid() })).query(async ({ ctx, input }) => {
    requireView(ctx.grants, 'documents')
    requireView(ctx.grants, 'general')
    const rows = await ctx.db
      .select({
        id: rider.id,
        engagementId: rider.engagementId,
        fileNameEnc: rider.fileNameEnc,
        mime: rider.mime,
        bytes: rider.bytes,
        hasFile: sql<boolean>`${rider.data} is not null`,
        filePurgedAt: rider.filePurgedAt,
        uploadedAt: rider.createdAt,
        checklistStatus: rider.checklistStatus,
        checklistNote: rider.checklistNote,
        isDemo: rider.isDemo,
        role: engagement.role,
        personId: person.id,
        legalName: person.legalName,
        preferredName: person.preferredName,
      })
      .from(rider)
      .innerJoin(engagement, eq(engagement.id, rider.engagementId))
      .innerJoin(person, eq(person.id, engagement.personId))
      .where(eq(engagement.productionId, input.productionId))
      .orderBy(asc(person.legalName), asc(rider.createdAt))
    const key = fieldKey()
    return rows.map(({ fileNameEnc, checklistStatus, ...r }) => ({
      ...r,
      checklistStatus: checklistStatus as ChecklistStatus,
      fileName: decryptField(fileNameEnc, RIDER_FILE_NAME_AAD, key),
    }))
  }),

  /**
   * Every rider's checklist, for the Rider requirements page, newest show
   * first. Items come back decrypted; the files stay on the server.
   */
  checklists: staffProcedure.query(async ({ ctx }) => {
    requireView(ctx.grants, 'documents')
    requireView(ctx.grants, 'general')
    const riders = await ctx.db
      .select({
        id: rider.id,
        fileNameEnc: rider.fileNameEnc,
        hasFile: sql<boolean>`${rider.data} is not null`,
        checklistStatus: rider.checklistStatus,
        checklistNote: rider.checklistNote,
        checklistAt: rider.checklistAt,
        uploadedAt: rider.createdAt,
        engagementId: engagement.id,
        role: engagement.role,
        legalName: person.legalName,
        preferredName: person.preferredName,
        productionId: production.id,
        productionTitle: production.title,
        opening: production.opening,
        seasonId: season.id,
        seasonName: season.name,
      })
      .from(rider)
      .innerJoin(engagement, eq(engagement.id, rider.engagementId))
      .innerJoin(person, eq(person.id, engagement.personId))
      .innerJoin(production, eq(production.id, engagement.productionId))
      .leftJoin(season, eq(season.id, production.seasonId))
      .orderBy(sql`${production.opening} desc nulls last`, asc(production.title), asc(person.legalName))
    const items = riders.length
      ? await ctx.db
          .select({
            id: riderItem.id,
            riderId: riderItem.riderId,
            contentEnc: riderItem.contentEnc,
            done: riderItem.done,
            doneAt: riderItem.doneAt,
          })
          .from(riderItem)
          .orderBy(asc(riderItem.riderId), asc(riderItem.position))
      : []
    const key = fieldKey()
    const byRider = new Map<string, (RiderRequirement & { id: string; done: boolean; doneAt: Date | null })[]>()
    for (const { contentEnc, riderId, ...item } of items) {
      const content = JSON.parse(decryptField(contentEnc, RIDER_ITEM_AAD, key)) as RiderRequirement
      const list = byRider.get(riderId) ?? []
      list.push({ ...item, section: content.section, text: content.text })
      byRider.set(riderId, list)
    }
    return {
      claudeReady: anthropicConfigured(),
      riders: riders.map(({ fileNameEnc, checklistStatus, ...r }) => ({
        ...r,
        checklistStatus: checklistStatus as ChecklistStatus,
        fileName: decryptField(fileNameEnc, RIDER_FILE_NAME_AAD, key),
        items: byRider.get(r.id) ?? [],
      })),
    }
  }),

  /** Ticks a checklist item, or unticks it. */
  setItemDone: staffProcedure.input(riderItemRef).mutation(async ({ ctx, input }) => {
    requireEdit(ctx.grants, ['documents'])
    const [row] = await ctx.db
      .select({ id: riderItem.id, riderId: riderItem.riderId, personId: engagement.personId })
      .from(riderItem)
      .innerJoin(rider, eq(rider.id, riderItem.riderId))
      .innerJoin(engagement, eq(engagement.id, rider.engagementId))
      .where(eq(riderItem.id, input.id))
      .limit(1)
    if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'That checklist item no longer exists.' })
    await ctx.db.transaction(async (tx) => {
      await tx
        .update(riderItem)
        .set({
          done: input.done,
          doneAt: input.done ? new Date() : null,
          doneBy: input.done ? ctx.user.id : null,
          updatedAt: new Date(),
        })
        .where(and(eq(riderItem.id, row.id), eq(riderItem.riderId, row.riderId)))
      await recordAudit(tx, {
        actorId: ctx.user.id,
        actorEmail: ctx.user.email,
        action: 'update',
        recordType: 'rider_checklist',
        recordId: row.riderId,
        personId: row.personId,
        fieldGroup: 'documents',
        detail: { item: row.id, done: input.done },
      })
    })
    return { id: row.id, done: input.done }
  }),

  /** Reads the rider again with Claude. Its checklist is replaced, ticks and all. */
  read: staffProcedure.input(riderRef).mutation(async ({ ctx, input }) => {
    requireEdit(ctx.grants, ['documents'])
    const r = await riderOrThrow(ctx.db, input.id)
    const [stored] = await ctx.db
      .select({ hasFile: sql<boolean>`${rider.data} is not null` })
      .from(rider)
      .where(eq(rider.id, r.id))
      .limit(1)
    if (!stored?.hasFile) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: "That rider's file has been deleted, so it can't be read again.",
      })
    }
    await startReading(ctx.db, [r.id])
    return { id: r.id }
  }),

  /** The Company Manager uploads a performer's rider. It goes in encrypted and never to Finance. */
  upload: staffProcedure.input(uploadRiderInput).mutation(async ({ ctx, input }) => {
    requireEdit(ctx.grants, ['documents'])
    const file = decodeFile(input.base64)
    const [eng] = await ctx.db
      .select({ id: engagement.id, personId: engagement.personId, isDemo: engagement.isDemo })
      .from(engagement)
      .where(eq(engagement.id, input.engagementId))
      .limit(1)
    if (!eng) throw new TRPCError({ code: 'NOT_FOUND', message: 'That engagement no longer exists.' })
    const [held] = await ctx.db.select({ n: count() }).from(rider).where(isNotNull(rider.data))
    if ((held?.n ?? 0) >= MAX_RIDERS_HELD) {
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'The app is holding as many riders as it can. Delete ones from past shows first.',
      })
    }
    const id = randomUUID()
    const result = await friendly(() =>
      ctx.db.transaction(async (tx) => {
        await tx.insert(rider).values({
          id,
          engagementId: eng.id,
          data: encryptRiderFile(file.bytes, id),
          fileNameEnc: encryptField(input.fileName, RIDER_FILE_NAME_AAD, fieldKey()),
          mime: file.mime,
          bytes: file.bytes.length,
          uploadedBy: ctx.user.id,
          isDemo: eng.isDemo,
        })
        await recordAudit(tx, {
          actorId: ctx.user.id,
          actorEmail: ctx.user.email,
          action: 'create',
          recordType: 'rider',
          recordId: id,
          personId: eng.personId,
          fieldGroup: 'documents',
          detail: { bytes: file.bytes.length, mime: file.mime },
        })
        return { id }
      }),
    )
    // After the commit, so the reader finds the file. Without a key the rider
    // is marked as waiting for one; the upload itself still succeeds.
    await startReading(ctx.db, [id])
    return result
  }),

  /** Opens the rider. Every download is logged. Never for the demo guest. */
  download: staffProcedure.input(riderRef).mutation(async ({ ctx, input }) => {
    requireView(ctx.grants, 'documents')
    if (isGuestUserId(ctx.user.id)) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'The demo has no rider files to open.' })
    }
    const r = await riderOrThrow(ctx.db, input.id)
    const [stored] = await ctx.db.select({ data: rider.data }).from(rider).where(eq(rider.id, r.id)).limit(1)
    if (!stored?.data) throw new TRPCError({ code: 'NOT_FOUND', message: "That rider's file has been deleted." })
    await recordAudit(ctx.db, {
      actorId: ctx.user.id,
      actorEmail: ctx.user.email,
      action: 'download',
      recordType: 'rider',
      recordId: r.id,
      personId: r.personId,
      fieldGroup: 'documents',
    })
    return {
      fileName: decryptField(r.fileNameEnc, RIDER_FILE_NAME_AAD, fieldKey()),
      mime: r.mime,
      base64: decryptRiderFile(stored.data, r.id).toString('base64'),
    }
  }),

  /** Deletes a rider (the wrong file, say), its file and all. */
  remove: staffProcedure.input(riderRef).mutation(async ({ ctx, input }) => {
    requireEdit(ctx.grants, ['documents'])
    const r = await riderOrThrow(ctx.db, input.id)
    await ctx.db.transaction(async (tx) => {
      const gone = await tx.delete(rider).where(eq(rider.id, r.id)).returning({ id: rider.id })
      if (!gone.length) throw new TRPCError({ code: 'NOT_FOUND', message: RIDER_GONE })
      await recordAudit(tx, {
        actorId: ctx.user.id,
        actorEmail: ctx.user.email,
        action: 'delete',
        recordType: 'rider',
        recordId: r.id,
        personId: r.personId,
        fieldGroup: 'documents',
      })
    })
    return { id: r.id }
  }),
})
