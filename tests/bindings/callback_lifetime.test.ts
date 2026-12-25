// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

import { suite, test } from "../vitest-shim.ts";
import { expectSurvives } from "./utils/expectSurvives";

// Without the guards these scenarios read freed memory, which can crash the
// process, so they run in a child process, which checks each error itself.

const testTimeoutMs = 30000;

suite("callback lifetime", () => {
  test(
    "scalar function bind, init and function info throw after their callback",
    async () => {
      await expectSurvives("callbackLifetime", "scalar_infos");
    },
    testTimeoutMs,
  );
  test(
    "table function bind, init, local init and function info throw after their callback",
    async () => {
      await expectSurvives("callbackLifetime", "table_infos");
    },
    testTimeoutMs,
  );
  test(
    "a scalar function input chunk, its vectors and the output vector throw after the callback",
    async () => {
      await expectSurvives("callbackLifetime", "scalar_chunk");
    },
    testTimeoutMs,
  );
  test(
    "a table function output chunk and its vectors, including child vectors, throw after the callback",
    async () => {
      await expectSurvives("callbackLifetime", "table_chunk");
    },
    testTimeoutMs,
  );
  test(
    "chunks and vectors created during a callback keep working after it",
    async () => {
      await expectSurvives("callbackLifetime", "created_in_callback");
    },
    testTimeoutMs,
  );
  test(
    "info throws after a callback that threw",
    async () => {
      await expectSurvives("callbackLifetime", "thrown_callback_infos");
    },
    testTimeoutMs,
  );
});
