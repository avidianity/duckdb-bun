// Written vectors: values set on a data chunk, then read back directly, through a
// slice, and through DuckDB. Also the values whose reading @duckdb/node-api
// changed in 2.0.1-r.2: infinite dates and timestamps, and a leading U+FEFF.
import type { DuckDBConnection, DuckDBDataChunk, DuckDBType, DuckDBValue } from "@duckdb/node-api";
import { type Api, capture, parityFor, withConnection } from "./harness.ts";

const parity = parityFor(import.meta.path);

/** A column's type and the values to write to it, NULL included. */
function columns(api: Api): Record<string, [DuckDBType, DuckDBValue[]]> {
  const long = "longer than twelve bytes";
  return {
    varchar: [api.VARCHAR, ["\uFEFFabc", null, long, ""]],
    blob: [api.BLOB, [api.blobValue(new Uint8Array([1, 0, 255])), null, api.blobValue(long), api.blobValue("")]],
    bit: [api.BIT, [api.bitValue("101010"), null, api.bitValue("1".repeat(200)), api.bitValue("0")]],
    bignum: [api.BIGNUM, [2n ** 200n, null, -5n, 0n]],
    date: [api.DATE, [api.DuckDBDateValue.PosInf, api.DuckDBDateValue.NegInf, null, api.dateValue(20_000)]],
    list: [api.LIST(api.VARCHAR), [api.listValue(["a", null, long]), null, api.listValue([]), api.listValue([long])]],
    array: [api.ARRAY(api.INTEGER, 2), [api.arrayValue([1, null]), null, api.arrayValue([3, 4]), null]],
    struct: [
      api.STRUCT({ a: api.INTEGER, b: api.LIST(api.INTEGER) }),
      [api.structValue({ a: 1, b: api.listValue([1, 2]) }), null, api.structValue({ a: null, b: null }), null],
    ],
    map: [
      api.MAP(api.VARCHAR, api.INTEGER),
      [api.mapValue([{ key: long, value: 1 }]), null, api.mapValue([]), api.mapValue([{ key: "k", value: null }])],
    ],
    union: [
      api.UNION({ n: api.INTEGER, s: api.VARCHAR }),
      [api.unionValue("n", 1), null, api.unionValue("s", long), api.unionValue("s", null)],
    ],
    geometry: [api.GEOMETRY, [pointValue(api, 1, 2), null, pointValue(api, -3.5, 4), null]],
    variant: [
      api.VARIANT,
      [
        api.variantValue(42),
        null,
        api.variantValue(api.structValue({ a: api.listValue([1, null, 2]), b: long })),
        api.variantValue(null),
      ],
    ],
  };
}

/** A point as little-endian well-known binary. */
function pointValue(api: Api, x: number, y: number): DuckDBValue {
  const bytes = new Uint8Array(21);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, 1);
  view.setUint32(1, 1, true);
  view.setFloat64(5, x, true);
  view.setFloat64(13, y, true);
  return api.geometryValue(bytes);
}

async function readThroughDuckDB(connection: DuckDBConnection, type: DuckDBType, chunk: DuckDBDataChunk) {
  await connection.run(`CREATE TABLE written (v ${type})`);
  const appender = await connection.createAppender("written");
  appender.appendDataChunk(chunk);
  appender.closeSync();
  const reader = await connection.runAndReadAll("SELECT v, v::VARCHAR AS s FROM written");
  return { rows: reader.getRows(), json: reader.getRowsJson() };
}

for (const name of [
  "varchar",
  "blob",
  "bit",
  "bignum",
  "date",
  "list",
  "array",
  "struct",
  "map",
  "union",
  "geometry",
  "variant",
]) {
  parity(
    `written ${name} vector: direct reads, slices, overwrites and the appended rows`,
    (api) =>
      withConnection(api, async (connection) => {
        const [type, values] = columns(api)[name] as [DuckDBType, DuckDBValue[]];
        const chunk = api.DuckDBDataChunk.create([type]);
        chunk.setColumns([values]);
        const vector = chunk.getColumnVector(0);
        const slice = vector.slice(1, 2);
        const direct = vector.toArray();
        const sliced = { itemCount: slice.itemCount, items: slice.toArray(), nested: slice.slice(1, 1).toArray() };
        vector.setItem(1, values[0] as DuckDBValue);
        vector.setItem(0, null);
        vector.flush();
        return {
          direct,
          sliced,
          overwritten: await capture(() => vector.toArray()),
          appended: await readThroughDuckDB(connection, type, chunk),
        };
      }),
    { official: "ok" },
  );
}

parity(
  "a reset chunk reads the values written after the reset",
  (api) =>
    withConnection(api, async () => {
      const chunk = api.DuckDBDataChunk.create([api.VARCHAR, api.LIST(api.INTEGER)]);
      chunk.setRows([
        ["first, longer than twelve bytes", api.listValue([1, 2, 3])],
        [null, null],
      ]);
      const before = chunk.getRows();
      chunk.reset();
      chunk.setRows([["second", api.listValue([4])]]);
      return { before, after: chunk.getRows() };
    }),
  { official: "ok" },
);

parity(
  "infinite dates and timestamps, and a leading U+FEFF, in every accessor",
  (api) =>
    withConnection(api, async (connection) => {
      const types = ["DATE", "TIMESTAMP", "TIMESTAMP_S", "TIMESTAMP_MS", "TIMESTAMP_NS", "TIMESTAMPTZ"];
      const infinite = types.flatMap((type) => [
        `'infinity'::${type} AS "${type} max"`,
        `'-infinity'::${type} AS "${type} min"`,
      ]);
      const reader = await connection.runAndReadAll(
        `SELECT ${infinite.join(", ")}, '\uFEFFabc' AS "\uFEFFname", '\uFEFFlonger than twelve bytes' AS long`,
      );
      return {
        names: reader.columnNames(),
        rows: reader.getRows(),
        json: reader.getRowObjectsJson(),
        js: await capture(() => reader.getRowsJS()),
        strings: (reader.getRows()[0] ?? []).map(String),
      };
    }),
  { official: "ok" },
);
