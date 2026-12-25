// Vector, validity mask and raw data functions of the @duckdb/node-bindings
// contract. Semantics and error text follow the official binding
// (bindings/src/duckdb_node_bindings.cpp and conversion_helpers.h at the
// fork tag).
//
// vector_get_data, vector_get_validity and get_data_from_pointer return Buffers
// over DuckDB's memory, as the official external buffers do, of the byte count
// the caller asks for, checked against the vector's capacity
// (runtime/vector-bounds.ts). Each view keeps the handle that owns its memory reachable (runtime/scope.ts).
import { type Pointer, read, toArrayBuffer } from "bun:ffi";
import type { LogicalType, Value, Vector } from "../generated/contract.ts";
import {
  checkValidityRowInRange,
  expectBoolean,
  expectString,
  throwIndexOutOfRange,
  typedArrayBytes,
  uint32FromNumber,
} from "../runtime/convert.ts";
import { type Handle, unwrap } from "../runtime/handle.ts";
import { borrow, own } from "../runtime/kinds.ts";
import { slot, utf8 } from "../runtime/marshal.ts";
import { duckdb } from "../runtime/native.ts";
import { derived, liveOwnerOfBuffer, nativeCopy } from "../runtime/scope.ts";
import {
  checkByteRange,
  checkDataRange,
  checkStringRow,
  checkValidityRange,
  referenceValue,
  trackChildVector,
  trackOwnedVector,
  vectorOf,
  zeroStrings,
} from "../runtime/vector-bounds.ts";
import { vector_size } from "./data-chunk.ts";

export { vector_size };

function asHandle<T>(handle: Handle): T {
  return handle as unknown as T;
}

/** node-addon-api's ArrayBuffer cast. */
function arrayBufferOf(value: unknown): ArrayBuffer {
  if (!(value instanceof ArrayBuffer)) throw new Error("Invalid argument");
  return value;
}

/** A vector a parent vector owns, such as a list's child, kept alive through the parent. */
function childVector(parent: Handle, child: Pointer | null, kind: "struct" | "array" | "list"): Vector {
  return asHandle(trackChildVector(derived(parent, borrow("vector", child, parent)), parent, kind));
}

// --- vectors -------------------------------------------------------------------------------

export function create_vector(logical_type: LogicalType, capacity: number): Vector {
  const type = unwrap(logical_type, "logical type");
  const rows = uint32FromNumber(capacity);
  const vector = duckdb.duckdb_create_vector(type, rows) as Pointer | null;
  if (vector === null) throw new Error("Failed to create vector");
  zeroStrings(vector, 0, rows);
  return asHandle(trackOwnedVector(own("vector", vector), rows));
}

export function vector_get_column_type(vector: Vector): LogicalType {
  const type = duckdb.duckdb_vector_get_column_type(vectorOf(vector).ptr) as Pointer;
  return asHandle(own("logical type", type));
}

export function vector_get_data(vector: Vector, byte_count: number): Uint8Array {
  const handle = vectorOf(vector);
  const byteCount = uint32FromNumber(byte_count);
  checkDataRange(handle, 0, byteCount);
  const data = duckdb.duckdb_vector_get_data(handle.ptr) as Pointer | null;
  return nativeCopy(data, byteCount, handle);
}

export function vector_get_validity(vector: Vector, byte_count: number): Uint8Array {
  const handle = vectorOf(vector);
  const byteCount = uint32FromNumber(byte_count);
  checkValidityRange(handle, 0, byteCount);
  const validity = duckdb.duckdb_vector_get_validity(handle.ptr) as Pointer | null;
  // The contract types this as Uint8Array, but the official binding returns
  // null for a vector without a validity mask, and callers rely on it.
  if (validity === null) return null as unknown as Uint8Array;
  return nativeCopy(validity, byteCount, handle);
}

export function vector_ensure_validity_writable(vector: Vector): void {
  duckdb.duckdb_vector_ensure_validity_writable(vectorOf(vector).ptr);
}

/** The pointer of a vector that holds strings, with `row` among its rows. */
function stringVectorAt(vector: Vector, row: number): Pointer | null {
  const handle = vectorOf(vector);
  checkStringRow(handle, row);
  return handle.ptr;
}

/** The longest string a duckdb_string_t holds inline, after its 4-byte length. */
const INLINE_STRING_BYTES = 12;

/**
 * A copy of the bytes of the live string at `row_index`, or null for a NULL row,
 * whose duckdb_string_t may never have been written.
 */
export function vector_get_string_data(vector: Vector, row_index: number): Uint8Array | null {
  const row = uint32FromNumber(row_index);
  const ptr = stringVectorAt(vector, row);
  const validity = duckdb.duckdb_vector_get_validity(ptr) as Pointer | null;
  if (validity !== null && (read.u8(validity, row >>> 3) & (1 << (row & 7))) === 0) return null;
  const strings = duckdb.duckdb_vector_get_data(ptr) as Pointer;
  const offset = row * 16;
  const length = read.u32(strings, offset);
  const bytes = length <= INLINE_STRING_BYTES ? strings + offset + 4 : read.ptr(strings, offset + 8);
  return nativeCopy(bytes, length, undefined);
}

export function vector_assign_string_element(vector: Vector, index: number, str: string): void {
  const row = uint32FromNumber(index);
  const ptr = stringVectorAt(vector, row);
  // The _len variant keeps embedded NUL characters.
  const { bytes, length } = utf8(expectString(str));
  duckdb.duckdb_vector_assign_string_element_len(ptr, row, bytes, length);
}

export function vector_assign_string_element_len(vector: Vector, index: number, data: Uint8Array): void {
  const row = uint32FromNumber(index);
  const ptr = stringVectorAt(vector, row);
  const bytes = typedArrayBytes(data);
  // A zero-length view still needs a valid address; DuckDB reads none of it.
  duckdb.duckdb_vector_assign_string_element_len(
    ptr,
    row,
    bytes.byteLength === 0 ? new Uint8Array(1) : bytes,
    bytes.byteLength,
  );
}

export function list_vector_get_child(vector: Vector): Vector {
  const handle = vectorOf(vector);
  return childVector(handle, duckdb.duckdb_list_vector_get_child(handle.ptr) as Pointer | null, "list");
}

export function list_vector_get_size(vector: Vector): number {
  return Number(duckdb.duckdb_list_vector_get_size(vectorOf(vector).ptr));
}

export function list_vector_set_size(vector: Vector, size: number): void {
  const ptr = vectorOf(vector).ptr;
  const rows = uint32FromNumber(size);
  const previous = Number(duckdb.duckdb_list_vector_get_size(ptr));
  duckdb.duckdb_list_vector_set_size(ptr, rows);
  zeroStrings(duckdb.duckdb_list_vector_get_child(ptr) as Pointer | null, previous, rows);
}

export function list_vector_reserve(vector: Vector, required_capacity: number): void {
  const ptr = vectorOf(vector).ptr;
  duckdb.duckdb_list_vector_reserve(ptr, uint32FromNumber(required_capacity));
}

/**
 * Bounds-checked, unlike the official binding. Out of range, DuckDB throws a C++
 * exception across the C API, which node-addon-api happens to catch but which
 * aborts the process through bun:ffi, so the index is checked against the
 * vector's struct child count first (a union counts its tag).
 */
export function struct_vector_get_child(vector: Vector, index: number): Vector {
  const handle = vectorOf(vector);
  const ptr = handle.ptr;
  const childIndex = uint32FromNumber(index);
  if (ptr !== null) {
    const type = duckdb.duckdb_vector_get_column_type(ptr) as Pointer;
    const count = Number(duckdb.duckdb_struct_type_child_count(type));
    duckdb.duckdb_destroy_logical_type(slot(type));
    if (childIndex >= count) throwIndexOutOfRange(childIndex, count, "struct entry");
  }
  return childVector(handle, duckdb.duckdb_struct_vector_get_child(ptr, childIndex) as Pointer | null, "struct");
}

export function array_vector_get_child(vector: Vector): Vector {
  const handle = vectorOf(vector);
  return childVector(handle, duckdb.duckdb_array_vector_get_child(handle.ptr) as Pointer | null, "array");
}

export function vector_reference_value(vector: Vector, value: Value): void {
  const handle = vectorOf(vector);
  referenceValue(handle, unwrap(value, "value"));
}

// --- validity masks ---------------------------------------------------------------------------
//
// The duckdb_validity_* functions index a mask of uint64 words, where row r is
// bit r % 64 of word r / 64. On the little-endian platforms this package ships
// for, that is bit r % 8 of byte r / 8, so these read and write the Uint8Array
// directly instead of crossing into C, after the same bounds check.

function rowBit(mask: Uint8Array, row: number): { byte: number; bit: number } {
  checkValidityRowInRange(mask, row);
  return { byte: row >>> 3, bit: 1 << (row & 7) };
}

export function validity_row_is_valid(validity: Uint8Array | null, row_index: number): boolean {
  const row = uint32FromNumber(row_index);
  // A null mask means every row is valid, so there is nothing to bound.
  if (validity === null) return true;
  const mask = typedArrayBytes(validity);
  const { byte, bit } = rowBit(mask, row);
  return (mask[byte] & bit) !== 0;
}

function setRow(mask: Uint8Array, row: number, valid: boolean): void {
  const { byte, bit } = rowBit(mask, row);
  mask[byte] = valid ? mask[byte] | bit : mask[byte] & ~bit;
}

export function validity_set_row_validity(validity: Uint8Array, row_index: number, valid: boolean): void {
  const mask = typedArrayBytes(validity);
  const row = uint32FromNumber(row_index);
  setRow(mask, row, expectBoolean(valid));
}

export function validity_set_row_invalid(validity: Uint8Array, row_index: number): void {
  const mask = typedArrayBytes(validity);
  setRow(mask, uint32FromNumber(row_index), false);
}

export function validity_set_row_valid(validity: Uint8Array, row_index: number): void {
  const mask = typedArrayBytes(validity);
  setRow(mask, uint32FromNumber(row_index), true);
}

// --- raw data ---------------------------------------------------------------------------------

/**
 * The `byte_count` bytes a pointer stored at `pointer_offset` of `array_buffer`
 * points to: the out-of-line bytes of a duckdb_string_t in a copy of a vector's
 * data, copied as the official binding does. It throws when that vector is gone,
 * since the string lives in the vector's string heap.
 */
export function get_data_from_pointer(
  array_buffer: ArrayBuffer,
  pointer_offset: number,
  byte_count: number,
): Uint8Array {
  const buffer = arrayBufferOf(array_buffer);
  const offset = uint32FromNumber(pointer_offset);
  const byteCount = uint32FromNumber(byte_count);
  const owner = liveOwnerOfBuffer(buffer);
  const pointer = Number(new DataView(buffer).getBigUint64(offset, true));
  return nativeCopy(pointer, byteCount, owner);
}

function copyInto(
  target: Pointer | null,
  targetOffset: number,
  source: ArrayBuffer,
  sourceOffset: number,
  byteCount: number,
): void {
  // The bounds let a vector without data of its own take zero bytes only.
  if (target === null || byteCount === 0) return;
  new Uint8Array(toArrayBuffer(target, targetOffset, byteCount)).set(new Uint8Array(source, sourceOffset, byteCount));
}

export function copy_data_to_vector(
  target_vector: Vector,
  target_byte_offset: number,
  source_buffer: ArrayBuffer,
  source_byte_offset: number,
  source_byte_count: number,
): void {
  const handle = vectorOf(target_vector);
  const targetOffset = uint32FromNumber(target_byte_offset);
  const source = arrayBufferOf(source_buffer);
  const sourceOffset = uint32FromNumber(source_byte_offset);
  const byteCount = uint32FromNumber(source_byte_count);
  checkByteRange(sourceOffset, byteCount, source.byteLength, "Source data range out of bounds");
  checkDataRange(handle, targetOffset, byteCount);
  const target = duckdb.duckdb_vector_get_data(handle.ptr) as Pointer | null;
  copyInto(target, targetOffset, source, sourceOffset, byteCount);
}

export function copy_data_to_vector_validity(
  target_vector: Vector,
  target_byte_offset: number,
  source_buffer: ArrayBuffer,
  source_byte_offset: number,
  source_byte_count: number,
): void {
  const handle = vectorOf(target_vector);
  const targetOffset = uint32FromNumber(target_byte_offset);
  const source = arrayBufferOf(source_buffer);
  const sourceOffset = uint32FromNumber(source_byte_offset);
  const byteCount = uint32FromNumber(source_byte_count);
  checkByteRange(sourceOffset, byteCount, source.byteLength, "Source data range out of bounds");
  checkValidityRange(handle, targetOffset, byteCount);
  const target = duckdb.duckdb_vector_get_validity(handle.ptr) as Pointer | null;
  if (target === null) {
    throw new Error("Vector validity is not writable; call vector_ensure_validity_writable first");
  }
  copyInto(target, targetOffset, source, sourceOffset, byteCount);
}
