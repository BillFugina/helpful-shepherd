import { db } from '../db/client.js'
import { readRider, RIDER_READ } from '../riders/read.js'
import { inngest } from './client.js'

const RETRIES = 3

// One run per rider, started when it's uploaded or someone asks to read it
// again. Nothing polls. Claude reads the file inside the step, so a slow read
// or an outage is retried here, not in the Company Manager's browser.
export const readRiderJob = inngest.createFunction(
  {
    id: 'read-rider',
    name: 'Read a rider into a checklist',
    triggers: { event: RIDER_READ },
    concurrency: { key: 'event.data.riderId', limit: 1 },
    retries: RETRIES,
  },
  async ({ event, step, attempt }) => {
    const riderId = String(event.data.riderId)
    const status = await step.run('read', () => readRider(db(), riderId, { lastTry: attempt >= RETRIES }))
    return { status }
  },
)

export const riderFunctions = [readRiderJob]
