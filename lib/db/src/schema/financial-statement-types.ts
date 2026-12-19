import { customType } from "drizzle-orm/pg-core";

// PostgreSQL domains are owned by the reviewed SQL migration, not drizzle-kit.
// Never use numeric(p,s): PostgreSQL would round before validating scale.
export const financialAmountDomains = {
  financial_source_amount: "VALUE > -10000000000000000 AND VALUE < 10000000000000000 AND VALUE = trunc(VALUE, 8)",
  financial_calculated_amount: "VALUE > -1000000000000000000000000 AND VALUE < 1000000000000000000000000 AND VALUE = trunc(VALUE, 8)",
} as const;

function decimal(value: string, integerDigits: number): string {
  if (typeof value !== "string" || !/^[+-]?\d+(?:\.\d+)?$/.test(value)) {
    throw new TypeError("Financial amounts must be plain exact-decimal strings");
  }
  const [whole = "", fraction = ""] = value.replace(/^[+-]/, "").split(".");
  if (whole.replace(/^0+/, "").length > integerDigits ||
      fraction.replace(/0+$/, "").length > 8) {
    throw new RangeError("Financial amount exceeds the approved domain bounds");
  }
  return value;
}

export const financialSourceAmount = customType<{ data: string; driverData: string }>({
  // drizzle-kit quotes custom type names as ONE identifier. An embedded
  // "public." would produce the wrong type "public.financial_source_amount".
  // The authoritative SQL explicitly qualifies the domain with public.
  dataType: () => "financial_source_amount",
  toDriver: value => decimal(value, 16),
  fromDriver: value => decimal(value, 16),
});
export const financialCalculatedAmount = customType<{ data: string; driverData: string }>({
  dataType: () => "financial_calculated_amount",
  toDriver: value => decimal(value, 24),
  fromDriver: value => decimal(value, 24),
});

// PostgreSQL xid8 is unsigned 64-bit. Keep it as a string, never a JS number.
function xid8(value: string): string {
  if (typeof value !== "string" || !/^\d+$/.test(value) ||
      BigInt(value) > 18446744073709551615n) throw new RangeError("Invalid xid8");
  return value;
}
export const financialXid8 = customType<{ data: string; driverData: string }>({
  dataType: () => "xid8",
  toDriver: xid8,
  fromDriver: xid8,
});
