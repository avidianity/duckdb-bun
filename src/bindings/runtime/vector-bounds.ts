// What a data chunk or vector handle is known to hold, which the C API cannot
// report, and the layout of its type. The raw data functions check their ranges
// against it, as the official binding does from v2.0.1-r.2 on
// (bindings/src/externals.h, "Vector bound assumptions").
//
// Rows a handle holds:
// - A chunk from create_data_chunk and a table function's output hold
//   duckdb_vector_size() rows. A fetched chunk and a scalar function's input hold
//   their size, and the scalar function's output holds its input's rows.
// - data_chunk_reset restores the capacity DuckDB built the chunk with:
//   duckdb_vector_size() rows, or a streamed chunk's own rows.
// - A vector from create_vector holds its capacity. A struct's child holds its
//   parent's rows, an array's child those times the array size, and a list's
//   child the list's current size.
//
// String rows DuckDB has not written are uninitialized memory, so they are zeroed
// where a handle gains them, and read as empty strings.
//
// vector_reference_value frees the vectors taken from its target, so it bumps a
// generation that those vectors check.

import { type Pointer, toArrayBuffer } from "bun:ffi";
import { Type } from "../generated/contract.ts";
import { type Handle, handleOf } from "./handle.ts";
import { slot } from "./marshal.ts";
import { duckdb } from "./native.ts";

const STRING_T_BYTES = 16;

const STRING_TYPES: ReadonlySet<number> = new Set([Type.VARCHAR, Type.BLOB, Type.BIT, Type.BIGNUM, Type.GEOMETRY]);

/** Bytes per row of each type with data of its own; DECIMAL and ENUM use their internal type's. */
const ELEMENT_WIDTH: Readonly<Record<number, number>> = {
  [Type.BOOLEAN]: 1,
  [Type.TINYINT]: 1,
  [Type.UTINYINT]: 1,
  [Type.SMALLINT]: 2,
  [Type.USMALLINT]: 2,
  [Type.INTEGER]: 4,
  [Type.UINTEGER]: 4,
  [Type.FLOAT]: 4,
  [Type.DATE]: 4,
  // Stored as INTEGER.
  [Type.SQLNULL]: 4,
  [Type.BIGINT]: 8,
  [Type.UBIGINT]: 8,
  [Type.DOUBLE]: 8,
  [Type.TIMESTAMP]: 8,
  [Type.TIMESTAMP_S]: 8,
  [Type.TIMESTAMP_MS]: 8,
  [Type.TIMESTAMP_NS]: 8,
  [Type.TIMESTAMP_TZ]: 8,
  [Type.TIMESTAMP_TZ_NS]: 8,
  [Type.TIME]: 8,
  [Type.TIME_NS]: 8,
  [Type.TIME_TZ]: 8,
  [Type.INTERVAL]: 16,
  [Type.HUGEINT]: 16,
  [Type.UHUGEINT]: 16,
  [Type.UUID]: 16,
  // An offset and a length.
  [Type.LIST]: 16,
  [Type.MAP]: 16,
  [Type.VARCHAR]: STRING_T_BYTES,
  [Type.BLOB]: STRING_T_BYTES,
  [Type.BIT]: STRING_T_BYTES,
  [Type.BIGNUM]: STRING_T_BYTES,
  [Type.GEOMETRY]: STRING_T_BYTES,
};

function typeId(type: Pointer): number {
  return duckdb.duckdb_get_type_id(type);
}

/** Runs `use` with a logical type the C API handed over, then destroys the type. */
function withType<T>(type: unknown, use: (type: Pointer) => T): T {
  try {
    return use(type as Pointer);
  } finally {
    duckdb.duckdb_destroy_logical_type(slot(type as Pointer));
  }
}

// --- chunks ---------------------------------------------------------------------------------

interface ChunkFacts {
  /** The rows every vector of the chunk is known to hold. */
  rows: number;
  /** The rows they hold after data_chunk_reset. */
  readonly resetRows: number;
  /** A callback's input, whose columns may only reference other data, so a reset would drop their buffers. */
  readonly input: boolean;
}

const chunks = new WeakMap<object, ChunkFacts>();

export function trackChunk<T extends Handle>(chunk: T, facts: ChunkFacts): T {
  chunks.set(chunk, facts);
  return chunk;
}

/** The facts of a chunk handle; every one is tracked where it is made. */
export function chunkFacts(chunk: object): ChunkFacts {
  return chunks.get(chunk) as ChunkFacts;
}

// --- vectors --------------------------------------------------------------------------------

interface Generation {
  count: number;
}

interface Layout {
  readonly elementWidth: number;
  readonly isString: boolean;
  /** Zero unless the vector is an ARRAY. */
  readonly arraySize: number;
}

interface VectorFacts {
  /** The rows the vector holds, or, with a `listParent`, per row of that list's child. */
  rows: number;
  readonly listParent?: Handle;
  /** Set for a vector from create_vector and the vectors taken from it. */
  readonly generation?: Generation;
  seenGeneration: number;
  /** True for the vector create_vector returned, not the ones taken from it. */
  readonly root: boolean;
  /** Read from the vector's type on first use. */
  layout?: Layout;
}

const vectors = new WeakMap<object, VectorFacts>();

export function trackOwnedVector<T extends Handle>(vector: T, rows: number): T {
  vectors.set(vector, { rows, generation: { count: 0 }, seenGeneration: 0, root: true });
  return vector;
}

/** A vector of a chunk, or one a callback was given. */
export function trackVector<T extends Handle>(vector: T, rows: number): T {
  vectors.set(vector, { rows, seenGeneration: 0, root: false });
  return vector;
}

export function trackChildVector<T extends Handle>(child: T, parent: Handle, kind: "struct" | "array" | "list"): T {
  const { rows, listParent, generation, seenGeneration } = factsOf(parent);
  const shared = { generation, seenGeneration, root: false };
  if (kind === "list") vectors.set(child, { ...shared, rows: 1, listParent: parent });
  else vectors.set(child, { ...shared, rows: kind === "array" ? rows * layoutOf(parent).arraySize : rows, listParent });
  return child;
}

function factsOf(vector: Handle): VectorFacts {
  return vectors.get(vector) as VectorFacts;
}

function elementWidth(id: number, type: Pointer): number {
  if (id === Type.DECIMAL) return ELEMENT_WIDTH[duckdb.duckdb_decimal_internal_type(type)] ?? 0;
  if (id === Type.ENUM) return ELEMENT_WIDTH[duckdb.duckdb_enum_internal_type(type)] ?? 0;
  return ELEMENT_WIDTH[id] ?? 0;
}

function layoutOf(vector: Handle): Layout {
  const facts = factsOf(vector);
  facts.layout ??= withType(duckdb.duckdb_vector_get_column_type(vector.ptr), (type) => {
    const id = typeId(type);
    return {
      elementWidth: elementWidth(id, type),
      isString: STRING_TYPES.has(id),
      arraySize: id === Type.ARRAY ? Number(duckdb.duckdb_array_type_array_size(type)) : 0,
    };
  });
  return facts.layout;
}

/** The vector handle behind `value`, refused once vector_reference_value has freed the vector. */
export function vectorOf(value: unknown): Handle<"vector"> {
  const vector = handleOf(value, "vector");
  const { generation, seenGeneration } = factsOf(vector);
  if (generation && generation.count !== seenGeneration) {
    throw new Error("Vector used after vector_reference_value replaced its parent's data");
  }
  return vector;
}

function rowCapacity(vector: Handle): number {
  const { rows, listParent } = factsOf(vector);
  return listParent ? Number(duckdb.duckdb_list_vector_get_size(listParent.ptr)) * rows : rows;
}

export function checkByteRange(offset: number, byteCount: number, capacity: number, message: string): void {
  if (offset + byteCount > capacity) throw new RangeError(message);
}

export function checkDataRange(vector: Handle, offset: number, byteCount: number): void {
  const capacity = rowCapacity(vector) * layoutOf(vector).elementWidth;
  checkByteRange(offset, byteCount, capacity, "Vector data range out of bounds");
}

export function checkValidityRange(vector: Handle, offset: number, byteCount: number): void {
  // A bit per row, in 64-bit words.
  const capacity = Math.ceil(rowCapacity(vector) / 64) * 8;
  checkByteRange(offset, byteCount, capacity, "Vector validity range out of bounds");
}

/** Throws unless the vector holds strings and `row` is one of its rows. */
export function checkStringRow(vector: Handle, row: number): void {
  if (!layoutOf(vector).isString) throw new Error("Vector does not hold strings");
  const capacity = rowCapacity(vector);
  if (row >= capacity) throw new RangeError(`Vector row index ${row} is out of range (capacity: ${capacity})`);
}

// --- unwritten strings ------------------------------------------------------------------------

function zeroStringsOfType(vector: Pointer | null, type: Pointer, begin: number, end: number): void {
  if (vector === null) return;
  const id = typeId(type);
  if (STRING_TYPES.has(id)) {
    const data = duckdb.duckdb_vector_get_data(vector) as Pointer | null;
    if (data === null) return;
    new Uint8Array(toArrayBuffer(data, begin * STRING_T_BYTES, (end - begin) * STRING_T_BYTES)).fill(0);
    return;
  }
  if (id === Type.ARRAY) {
    const size = Number(duckdb.duckdb_array_type_array_size(type));
    if (size === 0) return;
    const child = duckdb.duckdb_array_vector_get_child(vector) as Pointer | null;
    withType(duckdb.duckdb_array_type_child_type(type), (childType) =>
      zeroStringsOfType(child, childType, begin * size, end * size),
    );
    return;
  }
  // STRUCT, UNION and VARIANT are stored as structs; every other type has no children.
  const count = Number(duckdb.duckdb_struct_type_child_count(type));
  for (let i = 0; i < count; i++) {
    const childType = duckdb.duckdb_struct_type_child_type(type, i) as Pointer | null;
    if (childType === null) continue;
    const child = duckdb.duckdb_struct_vector_get_child(vector, i) as Pointer | null;
    withType(childType, () => zeroStringsOfType(child, childType, begin, end));
  }
}

/**
 * Zeroes the string rows [begin, end) of a vector, and of the struct and array
 * children under them. A list's child has rows of its own, zeroed as it grows.
 */
export function zeroStrings(vector: Pointer | null, begin: number, end: number): void {
  if (vector === null || begin >= end) return;
  withType(duckdb.duckdb_vector_get_column_type(vector), (type) => zeroStringsOfType(vector, type, begin, end));
}

/** Zeroes the string rows of every column of a chunk that holds `rows` rows. */
export function zeroChunkStrings(chunk: Pointer | null, rows: number): void {
  if (chunk === null) return;
  const count = Number(duckdb.duckdb_data_chunk_get_column_count(chunk));
  for (let i = 0; i < count; i++) {
    zeroStrings(duckdb.duckdb_data_chunk_get_vector(chunk, i) as Pointer | null, 0, rows);
  }
}

// --- vector_reference_value --------------------------------------------------------------------

/** Whether values of the two types are laid out the same in a vector. Names do not matter. */
function layoutsMatch(a: Pointer, b: Pointer): boolean {
  const id = typeId(a);
  if (id !== typeId(b)) return false;
  const childrenMatch = (child: (type: Pointer) => unknown): boolean =>
    withType(child(a), (childA) => withType(child(b), (childB) => layoutsMatch(childA, childB)));
  const membersMatch = (
    countOf: (type: Pointer) => number,
    memberOf: (type: Pointer, i: number) => unknown,
  ): boolean => {
    const count = countOf(a);
    if (count !== countOf(b)) return false;
    for (let i = 0; i < count; i++) {
      if (!childrenMatch((type) => memberOf(type, i))) return false;
    }
    return true;
  };
  switch (id) {
    case Type.DECIMAL:
      return duckdb.duckdb_decimal_internal_type(a) === duckdb.duckdb_decimal_internal_type(b);
    case Type.ENUM:
      return duckdb.duckdb_enum_internal_type(a) === duckdb.duckdb_enum_internal_type(b);
    case Type.LIST:
      return childrenMatch((type) => duckdb.duckdb_list_type_child_type(type));
    case Type.MAP:
      return (
        childrenMatch((type) => duckdb.duckdb_map_type_key_type(type)) &&
        childrenMatch((type) => duckdb.duckdb_map_type_value_type(type))
      );
    case Type.ARRAY:
      return (
        Number(duckdb.duckdb_array_type_array_size(a)) === Number(duckdb.duckdb_array_type_array_size(b)) &&
        childrenMatch((type) => duckdb.duckdb_array_type_child_type(type))
      );
    case Type.STRUCT:
      return membersMatch(
        (type) => Number(duckdb.duckdb_struct_type_child_count(type)),
        (type, i) => duckdb.duckdb_struct_type_child_type(type, i),
      );
    case Type.UNION:
      return membersMatch(
        (type) => Number(duckdb.duckdb_union_type_member_count(type)),
        (type, i) => duckdb.duckdb_union_type_member_type(type, i),
      );
    default:
      return true;
  }
}

/** Points a vector at one row holding `value`, which frees the vectors taken from it. */
export function referenceValue(vector: Handle, value: Pointer | null): void {
  const facts = factsOf(vector);
  if (!facts.root || !facts.generation) {
    throw new Error("vector_reference_value accepts only a vector from create_vector");
  }
  // The value owns its type, so the type is not destroyed here.
  const valueType = duckdb.duckdb_get_value_type(value) as Pointer;
  const matches = withType(duckdb.duckdb_vector_get_column_type(vector.ptr), (type) => layoutsMatch(type, valueType));
  if (!matches) throw new Error("vector_reference_value needs a value of the vector's type");
  duckdb.duckdb_vector_reference_value(vector.ptr, value);
  facts.rows = 1;
  facts.generation.count++;
  facts.seenGeneration = facts.generation.count;
}
