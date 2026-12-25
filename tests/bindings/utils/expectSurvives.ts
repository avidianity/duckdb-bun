import { fileURLToPath } from "node:url";
import { expect } from "../../vitest-shim.ts";

/** The time a fixture may take, below the timeout of the test that runs it. */
const FIXTURE_TIMEOUT_MS = 25_000;

/** Runs a scenario of a fixture in a child process, and expects it to pass without a crash. */
export async function expectSurvives(fixture: string, scenario: string): Promise<void> {
  const child = Bun.spawn(
    [process.execPath, fileURLToPath(new URL(`../fixtures/${fixture}.ts`, import.meta.url)), scenario],
    { stdout: "pipe", stderr: "pipe", timeout: FIXTURE_TIMEOUT_MS },
  );
  const [stdout, stderr] = await Promise.all([child.stdout.text(), child.stderr.text()]);
  const code = await child.exited;
  expect({ code, signal: child.signalCode, stderr }, `scenario "${scenario}"`).toEqual({
    code: 0,
    signal: null,
    stderr: "",
  });
  expect(stdout.trim()).toBe("done");
}
