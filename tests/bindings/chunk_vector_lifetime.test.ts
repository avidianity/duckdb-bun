// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

import { suite, test } from "../vitest-shim.ts";
import { expectSurvives } from "./utils/expectSurvives";

// Without the chunk kept alive these scenarios crash the process, so they run
// in a child process, which checks each result itself.

const testTimeoutMs = 30000;

suite("chunk vector lifetime", () => {
  test(
    "a vector from create_data_chunk used after the chunk is collected",
    async () => {
      await expectSurvives("chunkVectorLifetime", "created_chunk_vector");
    },
    testTimeoutMs,
  );
  test(
    "a vector from fetch_chunk used after the chunk is collected",
    async () => {
      await expectSurvives("chunkVectorLifetime", "fetched_chunk_vector");
    },
    testTimeoutMs,
  );
  test(
    "a vector from result_get_chunk used after the chunk is collected",
    async () => {
      await expectSurvives("chunkVectorLifetime", "result_chunk_vector");
    },
    testTimeoutMs,
  );
  test(
    "struct, array and list children used after the chunk and their parents are collected",
    async () => {
      await expectSurvives("chunkVectorLifetime", "chunk_vector_children");
    },
    testTimeoutMs,
  );
  test(
    "children taken before data_chunk_reset",
    async () => {
      await expectSurvives("chunkVectorLifetime", "children_after_reset");
    },
    testTimeoutMs,
  );
});
