// Display and compare the full stored precision without IEEE-754 conversions.
function scaled(value: string) {
  const match = /^(-?)(\d{1,24})(?:\.(\d{1,8}))?$/.exec(value);
  if (!match) throw new Error("Invalid financial decimal");
  return BigInt(`${match[1]}${match[2]}${(match[3] ?? "").padEnd(8, "0")}`);
}
export function exactDifference(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return null;
  try {
    const n = scaled(a) - scaled(b), absolute = n < 0n ? -n : n;
    const fraction = (absolute % 100000000n).toString().padStart(8, "0").replace(/0+$/, "");
    return `${n < 0n ? "-" : ""}${absolute / 100000000n}${fraction ? `.${fraction}` : ""}`;
  } catch { return null; }
}
export function exactMoney(value: string | null, currency: string) {
  if (value === null) return "\u2014";
  try {
    const amount = scaled(value), absolute = amount < 0n ? -amount : amount;
    const whole = new Intl.NumberFormat("en-US", { style: "currency", currency,
      minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(absolute / 100000000n);
    const fraction = (absolute % 100000000n).toString().padStart(8, "0").replace(/0+$/, "").padEnd(2, "0");
    return `${amount < 0n ? "-" : ""}${whole}.${fraction}`;
  } catch { return value; }
}
