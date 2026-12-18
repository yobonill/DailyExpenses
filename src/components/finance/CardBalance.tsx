import { formatCurrency } from "../../lib/money";
import type { Currency } from "../../models/finance";

export function CardBalance({ amount, currency }: { amount: number; currency: Currency }) {
  if (amount >= 0) return <>{formatCurrency(amount, currency)}</>;
  return <span className="card-credit">Saldo a favor {formatCurrency(-amount, currency)}</span>;
}
