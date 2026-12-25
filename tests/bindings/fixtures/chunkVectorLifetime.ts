// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

// Vectors used after their owned data chunk is collected, or after the chunk is
// reset. Without the chunk kept alive these crash the process or read freed
// memory.

import duckdb from "../../../src/bindings/index.ts";
import { must } from "../../must.ts";
import { collect, runScenario } from "./support.ts";

const rowCount = 2048;

function int32s(count: number, value: number) {
  return new Int32Array(count).fill(value).buffer;
}

function readInt32s(vector: duckdb.Vector, count: number) {
  const data = duckdb.vector_get_data(vector, count * 4);
  return new Int32Array(data.buffer, data.byteOffset, count);
}

// Writes count rows of value and reads them back.
function writeAndCheck(label: string, vector: duckdb.Vector, count: number, value: number) {
  duckdb.copy_data_to_vector(vector, 0, int32s(count, value), 0, count * 4);
  const items = readInt32s(vector, count);
  for (let i = 0; i < count; i++) {
    if (items[i] !== value) {
      throw new Error(`${label}: row ${i} is ${items[i]}, expected ${value}`);
    }
  }
}

function readString(vector: duckdb.Vector, row: number) {
  return Buffer.from(must(duckdb.vector_get_string_data(vector, row))).toString("utf8");
}

const integerType = () => duckdb.create_logical_type(duckdb.Type.INTEGER);

// A chunk with a STRUCT(a INTEGER), an INTEGER[4] and an INTEGER[] column,
// and a child of each.
function nestedChunk() {
  const chunk = duckdb.create_data_chunk([
    duckdb.create_struct_type([integerType()], ["a"]),
    duckdb.create_array_type(integerType(), 4),
    duckdb.create_list_type(integerType()),
  ]);
  const struct = duckdb.data_chunk_get_vector(chunk, 0);
  const array = duckdb.data_chunk_get_vector(chunk, 1);
  const list = duckdb.data_chunk_get_vector(chunk, 2);
  duckdb.list_vector_reserve(list, rowCount);
  duckdb.list_vector_set_size(list, rowCount);
  return {
    chunk,
    structChild: duckdb.struct_vector_get_child(struct, 0),
    arrayChild: duckdb.array_vector_get_child(array),
    listChild: duckdb.list_vector_get_child(list),
  };
}

type Children = Record<"structChild" | "arrayChild" | "listChild", duckdb.Vector>;

function checkChildren(children: Children, value: number) {
  writeAndCheck("struct child", children.structChild, rowCount, value);
  writeAndCheck("array child", children.arrayChild, rowCount * 4, value);
  writeAndCheck("list child", children.listChild, rowCount, value);
}

const longString = (i: number) => `a string longer than twelve bytes ${i}`;

async function filledChunkVectors(getChunk: (result: duckdb.Result) => Promise<duckdb.DataChunk | null>) {
  const db = await duckdb.open();
  const connection = await duckdb.connect(db);
  const result = await duckdb.query(
    connection,
    `select i::INTEGER as n, 'a string longer than twelve bytes ' || i as s from range(${rowCount}) t(i)`,
  );
  let chunk: duckdb.DataChunk | null = must(await getChunk(result));
  const size = duckdb.data_chunk_get_size(chunk);
  const integers = duckdb.data_chunk_get_vector(chunk, 0);
  const strings = duckdb.data_chunk_get_vector(chunk, 1);
  chunk = null;
  await collect();
  const items = readInt32s(integers, size);
  for (let i = 0; i < size; i++) {
    if (items[i] !== i) {
      throw new Error(`integer row ${i} is ${items[i]}`);
    }
    const s = readString(strings, i);
    if (s !== longString(i)) {
      throw new Error(`string row ${i} is ${JSON.stringify(s)}`);
    }
  }
  duckdb.disconnect_sync(connection);
  duckdb.close_sync(db);
}

const scenarios = {
  async created_chunk_vector() {
    let chunk: duckdb.DataChunk | null = duckdb.create_data_chunk([integerType()]);
    const vector = duckdb.data_chunk_get_vector(chunk, 0);
    chunk = null;
    await collect();
    writeAndCheck("vector", vector, rowCount, 7);
  },

  async fetched_chunk_vector() {
    await filledChunkVectors((result) => duckdb.fetch_chunk(result));
  },

  async result_chunk_vector() {
    await filledChunkVectors(async (result) => duckdb.result_get_chunk(result, 0));
  },

  // The list child's bound reads its parent's size, so the parent must live too.
  async chunk_vector_children() {
    const { structChild, arrayChild, listChild } = nestedChunk();
    await collect();
    checkChildren({ structChild, arrayChild, listChild }, 9);
  },

  // DuckDB 2.0.1 resets each vector to its cached buffer, so children taken
  // before the reset stay valid.
  async children_after_reset() {
    const children = nestedChunk();
    checkChildren(children, 3);
    duckdb.data_chunk_reset(children.chunk);
    const list = duckdb.data_chunk_get_vector(children.chunk, 2);
    duckdb.list_vector_reserve(list, rowCount);
    duckdb.list_vector_set_size(list, rowCount);
    checkChildren(children, 5);
  },
};

await runScenario(scenarios);
