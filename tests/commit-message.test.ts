// The commit-msg hook's rules (commitlint.config.ts), run as the hook runs them: a rule that
// @commitlint/config-conventional enables and the installed @commitlint/cli lacks fails every commit.
import { expect, test } from "bun:test";
import { join } from "node:path";

function commitlint(message: string): { exitCode: number | null; output: string } {
  const run = Bun.spawnSync([process.execPath, "--bun", "commitlint"], {
    cwd: join(import.meta.dir, ".."),
    stdin: Buffer.from(message),
  });
  return { exitCode: run.exitCode, output: `${run.stdout}${run.stderr}` };
}

test("a Conventional Commits message passes", () => {
  expect(commitlint("fix(bindings): keep the handle alive\n\nThe body explains why.\n")).toEqual({
    exitCode: 0,
    output: "",
  });
});

test("a message without a type, or with an attribution trailer, fails", () => {
  const untyped = commitlint("keep the handle alive\n");
  expect(untyped.exitCode).toBe(1);
  expect(untyped.output).toContain("[type-empty]");
  const attributed = commitlint("fix: keep the handle alive\n\nCo-Authored-By: A <a@example.com>\n");
  expect(attributed.exitCode).toBe(1);
  expect(attributed.output).toContain("[no-attribution]");
});
