// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

import { suite, test } from "../vitest-shim.ts";
import { expectSurvives } from "./utils/expectSurvives";

// Without deferring the disconnect or the destroy these scenarios can crash
// the process, so they run in a child process, which checks each result itself.

const testTimeoutMs = 30000;

suite("disconnect while in flight", () => {
  test(
    "query and prepare complete when disconnected in flight",
    async () => {
      await expectSurvives("disconnectInFlight", "query_and_prepare");
    },
    testTimeoutMs,
  );
  test(
    "extract statements completes when disconnected in flight",
    async () => {
      await expectSurvives("disconnectInFlight", "extract_statements");
    },
    testTimeoutMs,
  );
  test(
    "prepare extracted statement completes when disconnected in flight",
    async () => {
      await expectSurvives("disconnectInFlight", "prepare_extracted_statement");
    },
    testTimeoutMs,
  );
  test(
    "closing the database during a deferred disconnect lets the query complete",
    async () => {
      await expectSurvives("disconnectInFlight", "close_during_deferred_disconnect");
    },
    testTimeoutMs,
  );
  test(
    "callback client contexts throw during a deferred disconnect",
    async () => {
      await expectSurvives("disconnectInFlight", "callback_context_during_deferred_disconnect");
    },
    testTimeoutMs,
  );
  test(
    "execute prepared completes when its statement is destroyed in flight",
    async () => {
      await expectSurvives("disconnectInFlight", "execute_prepared_destroyed");
    },
    testTimeoutMs,
  );
});
