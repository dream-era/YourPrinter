import { AsyncLocalStorage } from "node:async_hooks";
import { after } from "next/server";

const runAfterContext = new AsyncLocalStorage<boolean>();

/**
 * Schedules background work via Next.js `after()` when inside a live request
 * lifecycle (so HTTP responses return immediately while Vercel waits for the
 * callback to finish). Outside a Next request scope (or when nested inside an
 * existing `runAfter` callback), awaits the task inline safely.
 */
export async function runAfter(task: () => Promise<void> | void): Promise<void> {
  if (runAfterContext.getStore()) {
    await task();
    return;
  }

  try {
    after(async () => {
      try {
        await runAfterContext.run(true, async () => {
          await task();
        });
      } catch (err) {
        console.error(
          "[runAfter] Background task failed:",
          err instanceof Error ? err.message : String(err)
        );
      }
    });
  } catch {
    // Outside a Next.js request scope (e.g. Node unit tests), run inline deterministically.
    await runAfterContext.run(true, async () => {
      await task();
    });
  }
}
