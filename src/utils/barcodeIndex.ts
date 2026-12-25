import type { Item, InventoryBalance, Warehouse } from '../types';
import { toEnglishDigits } from './security';

export interface ItemLookupIndexes {
  byId: Map<string, Item>;
  byBarcode: Map<string, Item>;
  byCode: Map<string, Item>;
  totalStockByItemId: Map<string, number>;
  warehouseById: Map<string, Warehouse>;
  warehouseBreakdownByItemId: Map<string, Array<{ warehouseId: string; warehouseName: string; quantity: number }>>;
}

export function normalizeLookupCode(raw: string | undefined | null): string {
  if (!raw) return '';
  return toEnglishDigits(String(raw)).trim().toLowerCase();
}

/**
 * Builds O(1) lookup maps for items, barcodes, SKU codes, warehouses, and real-time inventory balances.
 * Eliminates O(N*M) nested loops across barcode scanners, catalog lists, and managerial reports.
 */
export function buildItemLookupIndexes(
  items: Item[],
  inventory: InventoryBalance[] = [],
  warehouses: Warehouse[] = []
): ItemLookupIndexes {
  const byId = new Map<string, Item>();
  const byBarcode = new Map<string, Item>();
  const byCode = new Map<string, Item>();
  const totalStockByItemId = new Map<string, number>();
  const warehouseById = new Map<string, Warehouse>();
  const warehouseBreakdownByItemId = new Map<
    string,
    Array<{ warehouseId: string; warehouseName: string; quantity: number }>
  >();

  for (const w of warehouses) {
    if (w?.id) warehouseById.set(w.id, w);
  }

  for (const item of items) {
    if (!item?.id) continue;
    byId.set(item.id, item);
    if (item.barcode) {
      const b = normalizeLookupCode(item.barcode);
      if (b) byBarcode.set(b, item);
    }
    if (item.code) {
      const c = normalizeLookupCode(item.code);
      if (c) byCode.set(c, item);
    }
  }

  for (const inv of inventory) {
    if (!inv?.itemId) continue;
    const qty = Number(inv.quantity || 0);
    totalStockByItemId.set(inv.itemId, (totalStockByItemId.get(inv.itemId) || 0) + qty);

    const whName = warehouseById.get(inv.warehouseId)?.name || inv.warehouseId;
    const list = warehouseBreakdownByItemId.get(inv.itemId) || [];
    list.push({ warehouseId: inv.warehouseId, warehouseName: whName, quantity: qty });
    warehouseBreakdownByItemId.set(inv.itemId, list);
  }

  return {
    byId,
    byBarcode,
    byCode,
    totalStockByItemId,
    warehouseById,
    warehouseBreakdownByItemId,
  };
}

/**
 * O(1) lookup by barcode or SKU code (exact normalized match with automatic Persian/Arabic digit conversion).
 */
export function findItemFast(indexes: ItemLookupIndexes, rawCode: string | undefined | null): Item | undefined {
  const norm = normalizeLookupCode(rawCode);
  if (!norm) return undefined;
  return indexes.byBarcode.get(norm) || indexes.byCode.get(norm) || indexes.byId.get(norm);
}
