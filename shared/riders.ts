/**
 * Riders: a performer's own list of what they need (dressing room,
 * hospitality, tech, travel). Every rider is different. The Company Manager
 * uploads one on a production's Documents page and marks it as a rider, so it
 * stays out of the tax and bank checklist and never goes to Finance.
 *
 * The file is encrypted like a form, kept while the show needs it, and
 * deleted by the same retention backstop as forms (the set number of years
 * after the production closes). Downloads are logged. The guest demo and the
 * Claude connector never open a rider's file.
 */
import { z } from 'zod'
import { MAX_BASE64_CHARS } from './documents.js'

export const riderRef = z.object({ id: z.uuid() })

export const uploadRiderInput = z.object({
  engagementId: z.uuid(),
  fileName: z.string().trim().min(1).max(200),
  base64: z.string().min(8).max(MAX_BASE64_CHARS),
})

/** Riders held at once across the whole app. */
export const MAX_RIDERS_HELD = 300

/**
 * Where a rider's checklist stands. Claude reads each rider once it's
 * uploaded (server/riders/read.ts):
 * - waiting: queued, not read yet.
 * - ready: the checklist is built.
 * - failed: Claude couldn't read it; the note says why. It can be read again.
 * - no_key: the app has no ANTHROPIC_API_KEY, so nothing was sent.
 * - no_file: the file was deleted before it could be read.
 */
export const CHECKLIST_STATUSES = ['waiting', 'ready', 'failed', 'no_key', 'no_file'] as const
export type ChecklistStatus = (typeof CHECKLIST_STATUSES)[number]

export const CHECKLIST_STATUS_LABELS: Record<ChecklistStatus, string> = {
  waiting: 'Reading the rider…',
  ready: 'Checklist ready',
  failed: 'Couldn’t read this rider',
  no_key: 'Reading riders isn’t set up yet',
  no_file: 'The file was deleted before it was read',
}

/** Limits on what Claude may hand back, so a strange file can't flood the page. */
export const MAX_RIDER_ITEMS = 150
export const MAX_ITEM_CHARS = 400
export const MAX_SECTION_CHARS = 60

/** One requirement as Claude returns it, checked again here before it is saved. */
export const riderRequirement = z.object({
  section: z.string().trim().min(1).max(MAX_SECTION_CHARS),
  text: z.string().trim().min(1).max(MAX_ITEM_CHARS),
})
export const riderReading = z.object({ requirements: z.array(riderRequirement).max(MAX_RIDER_ITEMS) })
export type RiderRequirement = z.infer<typeof riderRequirement>

/** The same shape as JSON Schema, for Claude's structured output. */
export const RIDER_READING_JSON_SCHEMA = {
  type: 'object',
  properties: {
    requirements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          section: { type: 'string', description: 'A short heading, such as Dressing room or Hospitality.' },
          text: { type: 'string', description: 'One thing the venue must provide or do, in plain words.' },
        },
        required: ['section', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['requirements'],
  additionalProperties: false,
} as const

export const riderItemRef = z.object({ id: z.uuid(), done: z.boolean() })
