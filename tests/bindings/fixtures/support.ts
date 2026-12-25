// Helpers for the fixtures that run in a child process, because without the
// guard they check they can crash it.

type Scenarios = Record<string, () => Promise<void>>;

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Collects garbage and reuses the freed memory, so a use after free reads something other than the old contents. */
export async function collect(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    Bun.gc(true);
    await tick();
  }
  const junk: Buffer[] = [];
  for (let i = 0; i < 2000; i++) {
    junk.push(Buffer.alloc(256, 0x41));
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function expectThrows(label: string, fn: () => unknown, message: string): void {
  try {
    fn();
  } catch (e) {
    if (messageOf(e) === message) return;
    throw new Error(`${label}: threw "${messageOf(e)}", expected "${message}"`, { cause: e });
  }
  throw new Error(`${label}: did not throw, expected "${message}"`);
}

export async function expectRejects(label: string, promise: Promise<unknown>, message: string): Promise<void> {
  try {
    await promise;
  } catch (e) {
    if (messageOf(e).includes(message)) return;
    throw new Error(`${label}: rejected with "${messageOf(e)}", expected "${message}"`, { cause: e });
  }
  throw new Error(`${label}: resolved, expected "${message}"`);
}

export function expectEqual(label: string, actual: unknown, expected: unknown): void {
  if (actual !== expected) throw new Error(`${label}: got ${actual}, expected ${expected}`);
}

/** Runs the scenario named on the command line, and prints "done" when it passes. */
export async function runScenario(scenarios: Scenarios): Promise<void> {
  const name = process.argv[2] ?? "";
  const scenario = scenarios[name];
  if (!scenario) throw new Error(`unknown scenario: ${name}`);
  await scenario();
  console.log("done");
}
