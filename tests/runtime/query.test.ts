// The query, prepared statement, bind, pending and result families of the new
// bindings (src/bindings/api/query.ts), through the contract entry points the
// API and bindings suites cannot reach until the value and chunk families land.

import { afterAll, beforeAll, expect, test } from "bun:test";
import * as dc from "../../src/bindings/api/data-chunk.ts";
import * as db from "../../src/bindings/api/database.ts";
import * as q from "../../src/bindings/api/query.ts";
import * as vec from "../../src/bindings/api/vector.ts";
import { StatementType, Type } from "../../src/bindings/generated/contract.ts";

let database: Awaited<ReturnType<typeof db.open>>;
let connection: Awaited<ReturnType<typeof db.connect>>;

beforeAll(async () => {
  database = await db.open();
  connection = await db.connect(database);
});

afterAll(() => {
  db.disconnect_sync(connection);
  db.close_sync(database);
});

test("query returns column metadata and official out-of-range errors", async () => {
  const result = await q.query(connection, "SELECT 42::INTEGER AS answer, 'x' AS name");
  expect(q.column_count(result)).toBe(2);
  expect(q.column_name(result, 1)).toBe("name");
  expect(q.column_type(result, 0)).toBe(Type.INTEGER);
  expect(q.result_statement_type(result)).toBe(StatementType.SELECT);
  expect(q.result_is_streaming(result)).toBe(false);
  expect(() => q.column_name(result, 5)).toThrow(new RangeError("column index 5 is out of range (count: 2)"));
  expect(await q.fetch_chunk(result)).not.toBeNull();
  // Past the end, the official binding answers a chunk with no columns and no rows.
  const end = await q.fetch_chunk(result);
  expect(end).not.toBeNull();
  if (end) expect([dc.data_chunk_get_column_count(end), dc.data_chunk_get_size(end)]).toEqual([0, 0]);
  q.destroy_result_sync(result);
  q.destroy_result_sync(result);
  expect(() => q.column_count(result)).toThrow(new Error("Result destroyed"));
});

test("query errors carry DuckDB's text, and a disconnected connection the official one", async () => {
  await expect(q.query(connection, "SELECT * FROM missing_table")).rejects.toThrow(
    /^Catalog Error: Table with name missing_table does not exist/,
  );
  const other = await db.connect(database);
  db.disconnect_sync(other);
  await expect(q.query(other, "SELECT 1")).rejects.toStrictEqual(new Error("Failed to query: connection disconnected"));
});

test("prepare, bind and execute, with official bind errors", async () => {
  const prepared = await q.prepare(connection, "SELECT $a::BIGINT + 1 AS b, $s AS s");
  expect(q.nparams(prepared)).toBe(2);
  expect(q.parameter_name(prepared, 1)).toBe("a");
  expect(q.bind_parameter_index(prepared, "s")).toBe(2);
  q.bind_int64(prepared, 1, 41n);
  q.bind_varchar(prepared, 2, "héllo");
  expect(q.param_type(prepared, 1)).toBe(Type.BIGINT);
  expect(() => q.param_type(prepared, 0)).toThrow(new RangeError("parameter index 0 is out of range (count: 2)"));
  expect(() => q.bind_int64(prepared, 1, 1n << 64n)).toThrow(new Error("bigint out of int64 range"));
  expect(() => q.bind_int32(prepared, 9, 1)).toThrow(/^Failed to bind int32: /);
  const result = await q.execute_prepared(prepared);
  expect(q.row_count(result)).toBe(1);
  expect(q.result_chunk_count(result)).toBe(1);
  q.result_get_chunk(result, 0);
  q.destroy_result_sync(result);
  q.destroy_prepare_sync(prepared);
  expect(() => q.execute_prepared(prepared)).toThrow(new Error("Prepared statement destroyed"));
});

test("a prepared statement in flight completes when its connection is disconnected", async () => {
  // Repeated, because each attempt races the native thread that runs the statement.
  for (let i = 0; i < 50; i++) {
    const closing = await db.connect(database);
    const prepared = await q.prepare(closing, "SELECT sum(range) FROM range(1000)");
    const running = i % 2 === 0 ? q.execute_prepared(prepared) : q.execute_prepared_streaming(prepared);
    db.disconnect_sync(closing);
    expect(q.column_count(await running)).toBe(1);
  }
});

test("bind_blob reads any typed array by its byte length and refuses anything else as the official binding does", async () => {
  const prepared = await q.prepare(
    connection,
    "SELECT $1::BLOB = '\\x01\\x02'::BLOB AS same, octet_length($1::BLOB) AS n",
  );
  const bound = async () => {
    const result = await q.execute_prepared(prepared);
    const chunk = q.result_get_chunk(result, 0);
    const read = (column: number, bytes: number) =>
      Buffer.from(vec.vector_get_data(dc.data_chunk_get_vector(chunk, column), bytes));
    return { same: read(0, 1)[0] === 1, length: Number(read(1, 8).readBigInt64LE()) };
  };
  q.bind_blob(prepared, 1, new Uint8Array([9, 1, 2, 9]).subarray(1, 3));
  expect(await bound()).toEqual({ same: true, length: 2 });
  q.bind_blob(prepared, 1, new Uint16Array([0x0201]) as never);
  expect(await bound()).toEqual({ same: true, length: 2 });
  q.bind_blob(prepared, 1, new Uint8Array(0));
  expect(await bound()).toEqual({ same: false, length: 0 });
  for (const wrong of [null, undefined, prepared, "x", [1], new ArrayBuffer(1), new DataView(new ArrayBuffer(1))]) {
    expect(() => q.bind_blob(prepared, 1, wrong as never)).toThrow(new Error("Invalid argument"));
    // The statement and the index are checked first, and nothing is bound.
    expect(() => q.bind_blob(null as never, 1, wrong as never)).toThrow(/^Invalid prepared statement argument$/);
  }
  q.destroy_prepare_sync(prepared);
});

test("pending results run tasks and execute on a native thread", async () => {
  const prepared = await q.prepare(connection, "SELECT sum(range) FROM range(100000)");
  const pending = q.pending_prepared(prepared);
  q.pending_execute_check_state(pending);
  const result = await q.execute_pending(pending);
  expect(q.column_count(result)).toBe(1);
  q.destroy_pending_sync(pending);
  expect(() => q.pending_error(pending)).toThrow(new Error("Pending result destroyed"));
  q.destroy_result_sync(result);
});

test("extracted statements prepare one by one", async () => {
  const { extracted_statements, statement_count } = await q.extract_statements(
    connection,
    "CREATE TABLE t (i INTEGER); INSERT INTO t VALUES (1), (2)",
  );
  expect(statement_count).toBe(2);
  for (let i = 0; i < statement_count; i++) {
    const prepared = await q.prepare_extracted_statement(connection, extracted_statements, i);
    const result = await q.execute_prepared(prepared);
    if (i === 1) expect(q.rows_changed(result)).toBe(2);
  }
  const bad = await q.extract_statements(connection, "SELEC 1");
  expect(bad.statement_count).toBe(0);
  expect(q.extract_statements_error(bad.extracted_statements)).toMatch(/^Parser Error: syntax error/);
});

test("a struct bind checks the statement before the value, as the official binding does", () => {
  const notAStatement = connection as never;
  const invalid = new Error("Invalid prepared statement argument");
  expect(() => q.bind_date(notAStatement, 1, { days: 2 ** 40 })).toThrow(invalid);
  expect(() => q.bind_hugeint(notAStatement, 1, 2n ** 200n)).toThrow(invalid);
  expect(() => q.bind_decimal(notAStatement, 1, { width: 4, scale: 1, value: "x" as never })).toThrow(invalid);
  expect(() => q.bind_interval(notAStatement, 1, null as never)).toThrow(invalid);
});
