// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

import duckdb from "../../src/bindings/index.ts";
import { assert, expect, suite, test } from "../vitest-shim.ts";
import { expectSurvives } from "./utils/expectSurvives";
import { withConnection } from "./utils/withConnection";

// Without the in-flight check these scenarios can crash the process, so they
// run in a child process, which checks each result itself.

const testTimeoutMs = 30000;

const executingMessage = "Prepared statement is executing";

async function readInt32(result: duckdb.Result): Promise<number> {
  const chunk = await duckdb.fetch_chunk(result);
  if (!chunk) {
    throw new Error("expected a chunk");
  }
  const data = duckdb.vector_get_data(duckdb.data_chunk_get_vector(chunk, 0), 4);
  duckdb.destroy_result_sync(result);
  return new Int32Array(data.buffer, data.byteOffset, 1)[0];
}

// Every binding that writes the statement's bound values.
function valueWriters(prepared: duckdb.PreparedStatement): Record<string, () => void> {
  return {
    clear_bindings: () => duckdb.clear_bindings(prepared),
    bind_value: () => duckdb.bind_value(prepared, 1, duckdb.create_int32(2)),
    bind_boolean: () => duckdb.bind_boolean(prepared, 1, true),
    bind_int8: () => duckdb.bind_int8(prepared, 1, 2),
    bind_int16: () => duckdb.bind_int16(prepared, 1, 2),
    bind_int32: () => duckdb.bind_int32(prepared, 1, 2),
    bind_int64: () => duckdb.bind_int64(prepared, 1, 2n),
    bind_hugeint: () => duckdb.bind_hugeint(prepared, 1, 2n),
    bind_uhugeint: () => duckdb.bind_uhugeint(prepared, 1, 2n),
    bind_decimal: () => duckdb.bind_decimal(prepared, 1, { width: 4, scale: 1, value: 20n }),
    bind_uint8: () => duckdb.bind_uint8(prepared, 1, 2),
    bind_uint16: () => duckdb.bind_uint16(prepared, 1, 2),
    bind_uint32: () => duckdb.bind_uint32(prepared, 1, 2),
    bind_uint64: () => duckdb.bind_uint64(prepared, 1, 2n),
    bind_float: () => duckdb.bind_float(prepared, 1, 2),
    bind_double: () => duckdb.bind_double(prepared, 1, 2),
    bind_date: () => duckdb.bind_date(prepared, 1, { days: 2 }),
    bind_time: () => duckdb.bind_time(prepared, 1, { micros: 2n }),
    bind_timestamp: () => duckdb.bind_timestamp(prepared, 1, { micros: 2n }),
    bind_timestamp_tz: () => duckdb.bind_timestamp_tz(prepared, 1, { micros: 2n }),
    bind_interval: () => duckdb.bind_interval(prepared, 1, { months: 0, days: 2, micros: 0n }),
    bind_varchar: () => duckdb.bind_varchar(prepared, 1, "2"),
    bind_blob: () => duckdb.bind_blob(prepared, 1, new Uint8Array([2])),
    bind_null: () => duckdb.bind_null(prepared, 1),
  };
}

function expectAllThrowExecuting(prepared: duckdb.PreparedStatement) {
  for (const [name, write] of Object.entries(valueWriters(prepared))) {
    assert.throws(write, executingMessage, undefined, name);
  }
}

suite("bind while executing", () => {
  test(
    "clearing and rebinding throws while executing",
    async () => {
      await expectSurvives("bindWhileExecuting", "clear_and_rebind");
    },
    testTimeoutMs,
  );
  test(
    "rebinding throws while executing",
    async () => {
      await expectSurvives("bindWhileExecuting", "rebind");
    },
    testTimeoutMs,
  );

  test("every bind throws while execute_prepared is in flight", async () => {
    await withConnection(async (connection) => {
      const prepared = await duckdb.prepare(connection, "select $1::int as a");
      duckdb.bind_int32(prepared, 1, 1);
      const op = duckdb.execute_prepared(prepared);
      expectAllThrowExecuting(prepared);
      expect(await readInt32(await op)).toBe(1);
    });
  });
  test("every bind throws while execute_prepared_streaming is in flight", async () => {
    await withConnection(async (connection) => {
      const prepared = await duckdb.prepare(connection, "select $1::int as a");
      duckdb.bind_int32(prepared, 1, 1);
      const op = duckdb.execute_prepared_streaming(prepared);
      expectAllThrowExecuting(prepared);
      expect(await readInt32(await op)).toBe(1);
    });
  });
  test("clear_bindings throws while executing", async () => {
    await withConnection(async (connection) => {
      const prepared = await duckdb.prepare(connection, "select $1::int as a");
      duckdb.bind_int32(prepared, 1, 1);
      const op = duckdb.execute_prepared(prepared);
      assert.throws(() => duckdb.clear_bindings(prepared), executingMessage);
      expect(await readInt32(await op)).toBe(1);
    });
  });
  test("reading the statement works while executing", async () => {
    await withConnection(async (connection) => {
      const prepared = await duckdb.prepare(connection, "select $x::int as a");
      duckdb.bind_int32(prepared, 1, 1);
      const op = duckdb.execute_prepared(prepared);
      expect(duckdb.bind_parameter_index(prepared, "x")).toBe(1);
      expect(duckdb.nparams(prepared)).toBe(1);
      expect(duckdb.parameter_name(prepared, 1)).toBe("x");
      expect(duckdb.param_type(prepared, 1)).toBe(duckdb.Type.INTEGER);
      expect(duckdb.prepared_statement_column_count(prepared)).toBe(1);
      expect(duckdb.prepared_statement_column_name(prepared, 0)).toBe("a");
      expect(await readInt32(await op)).toBe(1);
    });
  });
  test("rebinding in the execute promise reaction works", async () => {
    await withConnection(async (connection) => {
      const prepared = await duckdb.prepare(connection, "select $1::int as a");
      duckdb.bind_int32(prepared, 1, 1);
      const second = duckdb.execute_prepared(prepared).then(async (result) => {
        duckdb.clear_bindings(prepared);
        duckdb.bind_int32(prepared, 1, 2);
        expect(await readInt32(result)).toBe(1);
        return duckdb.execute_prepared(prepared);
      });
      expect(await readInt32(await second)).toBe(2);
    });
  });
  test("rebinding after a rejected execute works", async () => {
    await withConnection(async (connection) => {
      const prepared = await duckdb.prepare(connection, "select $1::int as a");
      duckdb.bind_varchar(prepared, 1, "not a number");
      const second = duckdb.execute_prepared(prepared).then(
        () => {
          throw new Error("expected the execute to reject");
        },
        () => {
          duckdb.bind_int32(prepared, 1, 2);
          return duckdb.execute_prepared(prepared);
        },
      );
      expect(await readInt32(await second)).toBe(2);
    });
  });
  test("binds throw until every execute of the statement is done", async () => {
    await withConnection(async (connection) => {
      const prepared = await duckdb.prepare(connection, "select $1::int as a");
      duckdb.bind_int32(prepared, 1, 1);
      const first = duckdb.execute_prepared(prepared);
      const second = duckdb.execute_prepared(prepared);
      // Each worker completes in its own callback, so when the first settles
      // the other is still in flight.
      const firstDone = await Promise.race([first, second]);
      assert.throws(() => duckdb.bind_int32(prepared, 1, 2), executingMessage);
      const [a, b] = await Promise.all([first, second]);
      expect(a === firstDone || b === firstDone).toBe(true);
      expect(await readInt32(a)).toBe(1);
      expect(await readInt32(b)).toBe(1);
      duckdb.bind_int32(prepared, 1, 2);
      expect(await readInt32(await duckdb.execute_prepared(prepared))).toBe(2);
    });
  });
  test("a destroyed statement still reports destroyed while executing", async () => {
    await withConnection(async (connection) => {
      const prepared = await duckdb.prepare(connection, "select $1::int as a");
      duckdb.bind_int32(prepared, 1, 1);
      const op = duckdb.execute_prepared(prepared);
      duckdb.destroy_prepare_sync(prepared);
      assert.throws(() => duckdb.bind_int32(prepared, 1, 2), /^Prepared statement destroyed$/);
      expect(await readInt32(await op)).toBe(1);
    });
  });
});
