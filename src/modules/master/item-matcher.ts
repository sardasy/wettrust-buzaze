import type { Item } from "@prisma/client";
import { normalizeVendorName } from "./normalizer";

export function normalizeItemName(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/\r?\n/g, " ")
    .replace(/\s+/g, "")
    .replace(/™/g, "")
    .toLowerCase();
}

function stripTrailingProductCode(raw: string): string {
  // Strips trailing codes like "- 3630080337B3", "-3630020787A0", "3630020917B2"
  return raw.replace(/[\s\-]*36\d{8}[A-Z0-9]{2}\s*$/i, "").trim();
}

export interface ItemWithVendorName extends Item {
  vendorName?: string | null;
}

export interface ItemMatcher {
  match(params: {
    vendorId?: string | null;
    vendorName?: string | null;
    rawItemName: string;
    itemCode?: string | null;
  }): ItemWithVendorName | null;
}

export function createItemMatcher(items: ItemWithVendorName[]): ItemMatcher {
  const byVendorAndCode = new Map<string, ItemWithVendorName>();
  const byVendorAndNormName = new Map<string, ItemWithVendorName>();
  const byGlobalNormName = new Map<string, ItemWithVendorName>();
  const byGlobalCode = new Map<string, ItemWithVendorName>();

  function vendorKeys(item: ItemWithVendorName): string[] {
    const keys: string[] = [];
    if (item.vendorId) keys.push(`ID:${item.vendorId}`);
    if (item.vendorName) keys.push(`NAME:${normalizeVendorName(item.vendorName)}`);
    return keys;
  }

  for (const item of items) {
    const vKeys = vendorKeys(item);
    const candidates = [item.name, ...item.rawNameAliases];

    // Global fallback index (for ECOUNT/M7 items without a pre-assigned vendorId)
    if (item.ecountCode && !byGlobalCode.has(item.ecountCode.trim().toLowerCase())) {
      byGlobalCode.set(item.ecountCode.trim().toLowerCase(), item);
    }
    if (item.ecountItemCode && !byGlobalCode.has(item.ecountItemCode.trim().toLowerCase())) {
      byGlobalCode.set(item.ecountItemCode.trim().toLowerCase(), item);
    }
    for (const c of candidates) {
      const normFull = normalizeItemName(c);
      if (normFull && !byGlobalNormName.has(normFull)) {
        byGlobalNormName.set(normFull, item);
      }
      const stripped = normalizeItemName(stripTrailingProductCode(c));
      if (stripped && !byGlobalNormName.has(stripped)) {
        byGlobalNormName.set(stripped, item);
      }
    }

    for (const vk of vKeys) {
      if (item.vendorItemCode) {
        byVendorAndCode.set(`${vk}|${item.vendorItemCode.trim().toLowerCase()}`, item);
      }
      if (item.ecountCode) {
        byVendorAndCode.set(`${vk}|${item.ecountCode.trim().toLowerCase()}`, item);
      }

      for (const c of candidates) {
        const normFull = normalizeItemName(c);
        if (normFull && !byVendorAndNormName.has(`${vk}|${normFull}`)) {
          byVendorAndNormName.set(`${vk}|${normFull}`, item);
        }
        const stripped = normalizeItemName(stripTrailingProductCode(c));
        if (stripped && !byVendorAndNormName.has(`${vk}|${stripped}`)) {
          byVendorAndNormName.set(`${vk}|${stripped}`, item);
        }
      }
    }
  }

  return {
    match({ vendorId, vendorName, rawItemName, itemCode }) {
      const vKeys: string[] = [];
      if (vendorId) vKeys.push(`ID:${vendorId}`);
      if (vendorName) vKeys.push(`NAME:${normalizeVendorName(vendorName)}`);

      const normRaw = normalizeItemName(rawItemName);
      const normStripped = normalizeItemName(stripTrailingProductCode(rawItemName));
      const normCode = itemCode?.trim().toLowerCase() || "";

      for (const vk of vKeys) {
        if (normCode) {
          const hit = byVendorAndCode.get(`${vk}|${normCode}`);
          if (hit) return hit;
        }
        if (normRaw) {
          const hit = byVendorAndNormName.get(`${vk}|${normRaw}`);
          if (hit) return hit;
        }
        if (normStripped) {
          const hit = byVendorAndNormName.get(`${vk}|${normStripped}`);
          if (hit) return hit;
        }
      }

      // Vendor-agnostic exact fallback (matches M7 ECOUNT items whose vendorId is null)
      if (normCode) {
        const hit = byGlobalCode.get(normCode);
        if (hit) return hit;
      }
      if (normRaw) {
        const hit = byGlobalNormName.get(normRaw);
        if (hit) return hit;
      }
      if (normStripped) {
        const hit = byGlobalNormName.get(normStripped);
        if (hit) return hit;
      }
      return null;
    },
  };
}
