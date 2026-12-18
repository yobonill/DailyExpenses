import { formatCurrency } from "../../lib/money";
import type { Currency } from "../../models/finance";

export function CardBalance({ amount, currency, limit }: { amount: number; currency: Currency; limit?: number }) {
  if (limit !== undefined && amount > limit) return <span className="over-limit">
    {formatCurrency(amount, currency)} · Exceso {formatCurrency(amount - limit, currency)}
  </span>;
  if (amount >= 0) return <>{formatCurrency(amount, currency)}</>;
  return <span className="card-credit">Saldo a favor {formatCurrency(-amount, currency)}</span>;
}
