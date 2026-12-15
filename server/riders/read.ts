import Anthropic from '@anthropic-ai/sdk'
import { eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import {
  MAX_ITEM_CHARS,
  MAX_RIDER_ITEMS,
  MAX_SECTION_CHARS,
  RIDER_READING_JSON_SCHEMA,
  riderReading,
  type ChecklistStatus,
  type RiderRequirement,
} from '../../shared/riders.js'
import { recordAudit } from '../audit.js'
import { encryptField, fieldKey } from '../crypto/fields.js'
import type { Db } from '../db/client.js'
import { engagement, rider, riderItem } from '../db/schema.js'
import { decryptRiderFile } from '../documents/service.js'
import { inngest, inngestEnabled } from '../inngest/client.js'

// Reading a rider into a checklist. Uploading a rider sends one event, and an
// Inngest run reads it once: nothing polls. The file goes to Claude and nowhere
// else; what comes back is checked, encrypted and saved as checklist items.

export const RIDER_READ = 'app/rider.read'
/** The model that reads riders. Claude Opus 5.5, about 5 to 15 cents a rider. */
export const RIDER_MODEL = 'claude-opus-5-5'
/** Associated data for an item's encrypted content, so it can't be passed off as another column. */
export const RIDER_ITEM_AAD = 'rider_item.content'

export function anthropicConfigured(e: NodeJS.ProcessEnv = process.env): boolean {
  return !!e.ANTHROPIC_API_KEY
}

export type ReadResult = { ok: true; requirements: RiderRequirement[] } | { ok: false; note: string }
/** Reads one file into requirements. Claude in the app; a stand-in in tests. */
export type RiderReader = (file: { bytes: Buffer; mime: string }) => Promise<ReadResult>

const SYSTEM = `You read performers' riders for a theatre's company manager. A rider is a performer's list of what they need from the venue: dressing room, hospitality, food and drink, technical needs, travel, lodging, ground transport, security, guest tickets, merchandise and the like. Every rider is laid out differently.

Turn the rider into a checklist the company manager can work through. Each requirement is one thing the venue must provide, arrange or do, written as a short plain sentence that keeps the rider's specifics (counts, brands, sizes, times, temperatures). Split a list of separate items into separate requirements, and keep one requirement to one thing. Give each a short section heading, such as Dressing room, Hospitality, Technical, Travel, Lodging, Transport, Security, Tickets or Merchandise; reuse the rider's own headings when it has them. Keep the rider's order.

Leave out anything that isn't a requirement for the venue: names, phone numbers, email addresses, street addresses, bank or payment details, signatures, fees, and legal boilerplate. If the file holds no requirements at all, return an empty list.`

const ASK = 'Make the checklist for this rider.'

/**
 * Checks Claude's answer against the checklist shape. An item that runs long
 * is cut, and past the limit the rest are dropped, rather than losing the whole
 * checklist over one odd line.
 */
export function parseReading(text: string): ReadResult {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { ok: false, note: 'Claude’s answer wasn’t a checklist. Try reading it again.' }
  }
  const loose = z.object({ requirements: z.array(z.object({ section: z.string(), text: z.string() })) })
  const parsed = loose.safeParse(json)
  if (!parsed.success) {
    return { ok: false, note: 'Claude’s answer wasn’t a usable checklist. Try reading it again.' }
  }
  const requirements = parsed.data.requirements
    .map((r) => ({
      section: r.section.trim().slice(0, MAX_SECTION_CHARS).trim() || 'General',
      text: r.text.trim().slice(0, MAX_ITEM_CHARS).trim(),
    }))
    .filter((r) => r.text)
    .slice(0, MAX_RIDER_ITEMS)
  return { ok: true, requirements: riderReading.parse({ requirements }).requirements }
}

/** Reads a rider with Claude. The API key comes from ANTHROPIC_API_KEY. */
export function claudeReader(client: Anthropic = new Anthropic()): RiderReader {
  return async ({ bytes, mime }) => {
    const data = bytes.toString('base64')
    const file: Anthropic.Beta.BetaContentBlockParam =
      mime === 'application/pdf'
        ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
        : {
            type: 'image',
            source: { type: 'base64', media_type: mime === 'image/png' ? 'image/png' : 'image/jpeg', data },
          }
    const message = await client.beta.messages
      .stream({
        model: RIDER_MODEL,
        max_tokens: 32000,
        // If Claude Opus 5.5 declines, the API retries on the model Anthropic recommends.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: RIDER_READING_JSON_SCHEMA } },
        system: SYSTEM,
        messages: [{ role: 'user', content: [file, { type: 'text', text: ASK }] }],
      })
      .finalMessage()
    if (message.stop_reason === 'refusal') return { ok: false, note: 'Claude declined to read this file.' }
    if (message.stop_reason === 'max_tokens') return { ok: false, note: 'This rider is too long to read in one go.' }
    const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
    return parseReading(text)
  }
}

/** API errors that another try won't fix, with what to tell the Company Manager. */
function lastingFailure(error: unknown): string | null {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return 'Anthropic turned down the API key. Check ANTHROPIC_API_KEY in Vercel, then read it again.'
  }
  if (error instanceof Anthropic.BadRequestError) return 'Claude couldn’t open this file.'
  return null
}

async function setStatus(db: Db, id: string, status: ChecklistStatus, note: string | null = null) {
  await db
    .update(rider)
    .set({ checklistStatus: status, checklistNote: note, checklistAt: new Date(), updatedAt: new Date() })
    .where(eq(rider.id, id))
}

/**
 * Reads one rider and saves its checklist, replacing any earlier one. Errors a
 * retry might fix (rate limits, outages) are thrown for Inngest to retry; on
 * the last try the rider is marked failed first.
 */
export async function readRider(
  db: Db,
  riderId: string,
  opts: { reader?: RiderReader; lastTry?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<ChecklistStatus | 'gone'> {
  const [row] = await db
    .select({ id: rider.id, data: rider.data, mime: rider.mime, personId: engagement.personId })
    .from(rider)
    .innerJoin(engagement, eq(engagement.id, rider.engagementId))
    .where(eq(rider.id, riderId))
    .limit(1)
  if (!row) return 'gone'
  if (!row.data) {
    await setStatus(db, row.id, 'no_file')
    return 'no_file'
  }
  if (!opts.reader && !anthropicConfigured(opts.env)) {
    await setStatus(db, row.id, 'no_key')
    return 'no_key'
  }
  const reader = opts.reader ?? claudeReader()
  let result: ReadResult
  try {
    result = await reader({ bytes: decryptRiderFile(row.data, row.id), mime: row.mime })
  } catch (error) {
    const note = lastingFailure(error)
    if (!note) {
      if (opts.lastTry) {
        await setStatus(db, row.id, 'failed', 'Claude couldn’t be reached. Try reading it again later.')
      }
      throw error
    }
    result = { ok: false, note }
  }
  if (!result.ok) {
    await setStatus(db, row.id, 'failed', result.note)
    return 'failed'
  }
  const { requirements } = result
  const key = fieldKey()
  await db.transaction(async (tx) => {
    await tx.delete(riderItem).where(eq(riderItem.riderId, row.id))
    if (requirements.length) {
      await tx.insert(riderItem).values(
        requirements.map((r, position) => ({
          riderId: row.id,
          position,
          contentEnc: encryptField(JSON.stringify({ section: r.section, text: r.text }), RIDER_ITEM_AAD, key),
        })),
      )
    }
    await setStatus(tx, row.id, 'ready')
    await recordAudit(tx, {
      actorId: null,
      action: 'update',
      recordType: 'rider_checklist',
      recordId: row.id,
      personId: row.personId,
      fieldGroup: 'documents',
      via: 'system',
      detail: { items: requirements.length },
    })
  })
  return 'ready'
}

/**
 * A rider was uploaded, or someone asked to read it again: queue it. Without
 * Inngest (local development) it's read right away instead.
 */
export async function startReading(db: Db, riderIds: readonly string[]): Promise<void> {
  if (!riderIds.length) return
  if (!anthropicConfigured()) {
    await db
      .update(rider)
      .set({ checklistStatus: 'no_key', checklistNote: null, checklistAt: new Date() })
      .where(inArray(rider.id, [...riderIds]))
    return
  }
  await db
    .update(rider)
    .set({ checklistStatus: 'waiting', checklistNote: null, checklistAt: new Date() })
    .where(inArray(rider.id, [...riderIds]))
  if (inngestEnabled()) {
    try {
      await inngest.send(riderIds.map((riderId) => ({ name: RIDER_READ, data: { riderId } })))
    } catch (error) {
      console.error('could not queue a rider to read', error)
      await db
        .update(rider)
        .set({ checklistStatus: 'failed', checklistNote: 'It couldn’t be queued. Try reading it again.' })
        .where(inArray(rider.id, [...riderIds]))
    }
    return
  }
  for (const id of riderIds) {
    try {
      await readRider(db, id, { lastTry: true })
    } catch (error) {
      console.error('could not read a rider', error)
    }
  }
}
