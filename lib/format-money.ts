const amountFormat = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatMoney(value: number | null | undefined, currency = "USD") {
  if (value == null || !Number.isFinite(value)) return "\u2014";
  const code = currency.trim().toUpperCase() || "USD";
  const amount = amountFormat.format(Math.abs(value));
  const sign = value < 0 && amount !== "0.00" ? "-" : "";
  return `${sign}${code === "USD" ? "$" : code + " "}${amount}`;
}
