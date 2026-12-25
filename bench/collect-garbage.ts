/**
 * Collects all garbage, native memory included, so a measured run does not start with the last run's.
 *
 * Bun.gc(true) runs a Node-API addon's finalizers before it returns, but a FinalizationRegistry, which
 * frees the handles of this package (ADR 0002), only runs its callbacks on the next turn of the event
 * loop. The second collection returns the memory those callbacks freed to the OS.
 */
export async function collectGarbage(): Promise<void> {
  Bun.gc(true);
  await Bun.sleep(0);
  Bun.gc(true);
}
