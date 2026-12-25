// Derived from duckdb-node-neo v2.0.0-r.1 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

import duckdb from "../../bindings/index.ts";
import type { DuckDBDecimalType } from "../DuckDBType";
import type { DuckDBDecimalValue } from "../values";
import { DuckDBValidity } from "./DuckDBValidity";
import { DuckDBVector } from "./DuckDBVector";
import { getDecimal32, getInt32, setInt32, vectorData } from "./dataAccessors";

export class DuckDBDecimal32Vector extends DuckDBVector<DuckDBDecimalValue> {
  private readonly decimalType: DuckDBDecimalType;
  private readonly dataView: DataView;
  private readonly validity: DuckDBValidity;
  private readonly vector: duckdb.Vector;
  /** This vector's first row in the native vector; nonzero for a slice. */
  private readonly itemOffset: number;
  private readonly _itemCount: number;
  constructor(
    decimalType: DuckDBDecimalType,
    dataView: DataView,
    validity: DuckDBValidity,
    vector: duckdb.Vector,
    itemCount: number,
    itemOffset = 0,
  ) {
    super();
    this.itemOffset = itemOffset;
    this.decimalType = decimalType;
    this.dataView = dataView;
    this.validity = validity;
    this.vector = vector;
    this._itemCount = itemCount;
  }
  static fromRawVector(
    decimalType: DuckDBDecimalType,
    vector: duckdb.Vector,
    itemCount: number,
  ): DuckDBDecimal32Vector {
    const data = vectorData(vector, itemCount * 4);
    const dataView = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const validity = DuckDBValidity.fromVector(vector, itemCount);
    return new DuckDBDecimal32Vector(decimalType, dataView, validity, vector, itemCount);
  }
  public override get type(): DuckDBDecimalType {
    return this.decimalType;
  }
  public override get itemCount(): number {
    return this._itemCount;
  }
  public override getItem(itemIndex: number): DuckDBDecimalValue | null {
    return this.validity.itemValid(itemIndex) ? getDecimal32(this.dataView, itemIndex * 4, this.decimalType) : null;
  }
  public getScaledValue(itemIndex: number): number | null {
    return this.validity.itemValid(itemIndex) ? getInt32(this.dataView, itemIndex * 4) : null;
  }
  public override setItem(itemIndex: number, value: DuckDBDecimalValue | null) {
    if (value != null) {
      setInt32(this.dataView, itemIndex * 4, Number(value.value));
      this.validity.setItemValid(itemIndex, true);
    } else {
      this.validity.setItemValid(itemIndex, false);
    }
  }
  public override flush() {
    duckdb.copy_data_to_vector(
      this.vector,
      this.itemOffset * 4,
      this.dataView.buffer as ArrayBuffer,
      this.dataView.byteOffset,
      this.dataView.byteLength,
    );
    this.validity.flush(this.vector);
  }
  public override slice(offset: number, length: number): DuckDBDecimal32Vector {
    return new DuckDBDecimal32Vector(
      this.decimalType,
      new DataView(this.dataView.buffer, this.dataView.byteOffset + offset * 4, length * 4),
      this.validity.slice(offset),
      this.vector,
      length,
      this.itemOffset + offset,
    );
  }
}
