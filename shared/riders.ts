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
