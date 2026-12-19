// Fixed eight-decimal arithmetic. Amounts never pass through Number.
const SCALE = 100_000_000n;
export function units(value: string): bigint {
  const match = /^(-?)(\d{1,16})(?:\.(\d{1,8}))?$/.exec(value);
  if (!match) throw new Error("Invalid financial decimal.");
  return (match[1] ? -1n : 1n) * (BigInt(match[2]!) * SCALE + BigInt((match[3] ?? "").padEnd(8, "0")));
}
export function decimal(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const fraction = (absolute % SCALE).toString().padStart(8, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${absolute / SCALE}${fraction ? "." + fraction : ""}`;
}
export function sum(values: Iterable<string>) { let total = 0n; for (const value of values) total += units(value); return decimal(total); }
export function percent(numerator: string, denominator: string): string | null {
  const n = units(numerator), d = units(denominator);
  if (d === 0n) return null;
  const negative = (n < 0n) !== (d < 0n);
  const a = (n < 0n ? -n : n) * 10_000n, b = d < 0n ? -d : d;
  const hundredths = (a + b / 2n) / b;
  return `${negative && hundredths !== 0n ? "-" : ""}${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}`;
}