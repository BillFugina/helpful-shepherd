/**
 * Which kind of deployment this is.
 *
 * - demo (the default, when APP_MODE is unset): the public portfolio demo.
 *   "Try the demo" guest sign-in, the guided tour, the demo clock, the
 *   simulated flight feed, the staff live flight test and the demo seed.
 * - production: the theater's own copy, for real people. Every demo feature
 *   is off and can't be turned back on with another setting, the seed script
 *   refuses to plant demo data, and flights are never simulated.
 *
 * Fails closed: any value other than "demo" counts as production, so a typo
 * never turns the demo on beside real data (env() also rejects the typo).
 */
export type AppMode = 'demo' | 'production'

export function appMode(e: { APP_MODE?: string | undefined } = process.env): AppMode {
  const raw = e.APP_MODE?.trim()
  return raw === undefined || raw === '' || raw === 'demo' ? 'demo' : 'production'
}

/** True on the public demo, false on a production deployment. */
export function demoFeaturesOn(e: { APP_MODE?: string | undefined } = process.env): boolean {
  return appMode(e) === 'demo'
}
