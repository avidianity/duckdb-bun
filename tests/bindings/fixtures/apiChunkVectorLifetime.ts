// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

// Column vectors used after their data chunk is collected, after it is reset,
// or before they are written. Without the chunk kept alive or the strings
// zeroed, these crash the process or read freed memory.

import {
  type DuckDBBlobValue,
  DuckDBDataChunk,
  DuckDBInstance,
  type DuckDBStructValue,
  INTEGER,
  STRUCT,
  VARCHAR,
} from "../../../src/api";
import { must } from "../../must.ts";
import { collect, runScenario } from "./support.ts";

const rowCount = 2048;

const longString = (i: number) => `a string longer than twelve bytes ${i}`;

const scenarios = {
  async flush_created_chunk_column() {
    let chunk: DuckDBDataChunk | null = DuckDBDataChunk.create([INTEGER], rowCount);
    const vector = chunk.getColumnVector(0);
    chunk = null;
    await collect();
    for (let i = 0; i < rowCount; i++) {
      vector.setItem(i, i);
    }
    vector.flush();
  },

  async flush_created_chunk_struct_column() {
    let chunk: DuckDBDataChunk | null = DuckDBDataChunk.create([STRUCT({ a: INTEGER, b: VARCHAR })], rowCount);
    const vector = chunk.getColumnVector(0);
    chunk = null;
    await collect();
    for (let i = 0; i < rowCount; i++) {
      vector.setItem(i, null);
    }
    vector.flush();
  },

  async read_fetched_chunk_column() {
    const instance = await DuckDBInstance.create();
    const connection = await instance.connect();
    const result = await connection.run(
      `select 'a string longer than twelve bytes ' || i as s from range(${rowCount}) t(i)`,
    );
    let chunk: DuckDBDataChunk | null = must(await result.fetchChunk());
    const vector = chunk.getColumnVector(0);
    chunk = null;
    await collect();
    for (let i = 0; i < vector.itemCount; i++) {
      const item = vector.getItem(i);
      if (item !== longString(i)) {
        throw new Error(`row ${i} is ${JSON.stringify(item)}`);
      }
    }
    connection.closeSync();
    instance.closeSync();
  },

  // A new chunk's strings were never written. Unzeroed, they can point
  // anywhere, and reading them crashed.
  async read_unwritten_columns() {
    for (let k = 0; k < 200; k++) {
      const used = DuckDBDataChunk.create([VARCHAR], rowCount);
      used.setColumnValues(
        0,
        Array.from({ length: rowCount }, (_, i) => longString(i)),
      );
      const chunk = DuckDBDataChunk.create([VARCHAR, STRUCT({ s: VARCHAR })], rowCount);
      const strings = chunk.getColumnValues(0);
      const structs = chunk.getColumnValues(1);
      for (let i = 0; i < rowCount; i++) {
        if (strings[i] !== "" || (structs[i] as DuckDBStructValue).entries.s !== "") {
          throw new Error(`row ${i} is ${JSON.stringify(String(strings[i]))}`);
        }
      }
    }
  },

  // A reset frees the strings that columns got before it point at.
  async read_held_columns_after_reset() {
    const instance = await DuckDBInstance.create();
    const connection = await instance.connect();
    const result = await connection.run(
      `select 'a string longer than twelve bytes ' || i as s, s::BLOB as b from range(${rowCount}) t(i)`,
    );
    const chunk = must(await result.fetchChunk());
    const strings = chunk.getColumnVector(0);
    const blobs = chunk.getColumnVector(1);
    chunk.reset();
    await collect();
    for (let i = 0; i < rowCount; i++) {
      const string = strings.getItem(i);
      const blob = blobs.getItem(i) as DuckDBBlobValue;
      if (string !== "" || blob.bytes.length !== 0) {
        throw new Error(`row ${i} is ${JSON.stringify(String(string))}, ${JSON.stringify(String(blob))}`);
      }
    }
    connection.closeSync();
    instance.closeSync();
  },
};

await runScenario(scenarios);
