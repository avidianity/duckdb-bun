// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

import { expectSurvives } from "../bindings/utils/expectSurvives";
import { suite, test } from "../vitest-shim.ts";

// Without the chunk kept alive or the strings zeroed, these scenarios crash the
// process or read freed memory, so they run in a child process, which checks
// each result itself.

const testTimeoutMs = 30000;

suite("chunk vector lifetime", () => {
  test(
    "flushing a created chunk column after the chunk is collected",
    async () => {
      await expectSurvives("apiChunkVectorLifetime", "flush_created_chunk_column");
    },
    testTimeoutMs,
  );
  test(
    "flushing a struct column after the chunk is collected",
    async () => {
      await expectSurvives("apiChunkVectorLifetime", "flush_created_chunk_struct_column");
    },
    testTimeoutMs,
  );
  test(
    "reading a fetched chunk column after the chunk is collected",
    async () => {
      await expectSurvives("apiChunkVectorLifetime", "read_fetched_chunk_column");
    },
    testTimeoutMs,
  );
  test(
    "reading string columns of a new chunk before writing them",
    async () => {
      await expectSurvives("apiChunkVectorLifetime", "read_unwritten_columns");
    },
    testTimeoutMs,
  );
  test(
    "reading long strings from columns got before DuckDBDataChunk.reset()",
    async () => {
      await expectSurvives("apiChunkVectorLifetime", "read_held_columns_after_reset");
    },
    testTimeoutMs,
  );
});
