import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { clearDraft, readDraft, storeDraft } from "../lib/localState";
import { formatMoney, parseMoneyToCents } from "../lib/money";
import { CASH_ACCOUNT_ID, calculateTransferFeeMinor, getActiveBankAccounts, getMoneyAccountSpendableBalance, isSelectableMoneyAccount, moneyAccountLabel } from "../lib/moneyLedger";
import { EXPENSE_CATEGORIES } from "../config/financeCategories";
import type { NewExpenseInput } from "../hooks/useExpenses";
import type { ExpenseCurrency, ExpensePaymentMethod } from "../models/expense";
import type { FinancialData } from "../models/finance";
import { toLocalDateKey } from "../lib/date";
import { validatePastDate } from "../lib/financialReview";

interface CaptureViewProps {
  onCreate: (input: NewExpenseInput) => Promise<unknown>;
  onSaved: () => void;
  data: FinancialData;
  activeCardName?: string;
  transferFeeRatePercent: number;
}

const PAYMENT_METHOD_LABELS: Record<ExpensePaymentMethod, string> = {
  cash: "Efectivo",
  debit: "Tarjeta de débito",
  transfer: "Transferencia",
  creditCard: "Tarjeta de crédito",
};

export function CaptureView({ onCreate, onSaved, data, activeCardName, transferFeeRatePercent }: CaptureViewProps) {
  const initialDraft = useMemo(readDraft, []);
  const bankAccounts = getActiveBankAccounts(data);
  const [name, setName] = useState(initialDraft.name);
  const [price, setPrice] = useState(initialDraft.price);
  const [quantity, setQuantity] = useState(initialDraft.quantity || "1");
  const [category, setCategory] = useState(initialDraft.category);
  const [paymentMethod, setPaymentMethod] = useState<ExpensePaymentMethod | "">(initialDraft.paymentMethod);
  const [moneyAccountId, setMoneyAccountId] = useState(((initialDraft.name.trim() || initialDraft.price) ? initialDraft.moneyAccountId : "") || bankAccounts[0]?.id || "");
  const [currency, setCurrency] = useState<ExpenseCurrency>(initialDraft.currency);
  const [includeTransferFee, setIncludeTransferFee] = useState(initialDraft.includeTransferFee);
  const [transferFee, setTransferFee] = useState(initialDraft.transferFee);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [occurredDate, setOccurredDate] = useState(toLocalDateKey());
  const [includedInOpeningBalance,setIncludedInOpeningBalance] = useState(false);

  const nameRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  const paymentRef = useRef<HTMLSelectElement>(null);
  const categoryRef = useRef<HTMLSelectElement>(null);

  const cleanName = name.trim();
  const unitPriceCents = parseMoneyToCents(price);
  const quantityNumber = Number(quantity);
  const validQuantity = Number.isInteger(quantityNumber) && quantityNumber > 0;
  const showPrice = cleanName.length > 0;
  const showQuantity = showPrice && unitPriceCents !== null;
  const cardReady = paymentMethod !== "creditCard" || Boolean(activeCardName);
  const sourceReady = paymentMethod === "cash"
    ? isSelectableMoneyAccount(data, CASH_ACCOUNT_ID, "cash")
    : paymentMethod === "debit" || paymentMethod === "transfer"
      ? isSelectableMoneyAccount(data, moneyAccountId, paymentMethod === "debit" ? "debitCard" : "bankTransfer")
      : paymentMethod === "creditCard";
  const canSave = showQuantity && validQuantity && Boolean(category) && Boolean(paymentMethod) && cardReady && sourceReady && !saving;
  const totalCents = unitPriceCents && validQuantity ? unitPriceCents * quantityNumber : 0;
  const suggestedFee = calculateTransferFeeMinor(totalCents, transferFeeRatePercent);
  const transferFeeCents = (paymentMethod === "transfer" || paymentMethod === "debit") && includeTransferFee
    ? parseMoneyToCents(transferFee)
    : 0;

  useEffect(() => {
    storeDraft({ name, price, quantity, category, currency, paymentMethod, moneyAccountId, includeTransferFee, transferFee });
  }, [category, currency, includeTransferFee, moneyAccountId, name, paymentMethod, price, quantity, transferFee]);

  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  const reset = () => {
    setName("");
    setPrice("");
    setQuantity("1");
    setCategory("");
    setPaymentMethod("");
    setMoneyAccountId(bankAccounts[0]?.id || "");
    setCurrency("DOP");
    setIncludeTransferFee(false);
    setTransferFee("");
    setOccurredDate(toLocalDateKey());
    setIncludedInOpeningBalance(false);
    clearDraft();
    requestAnimationFrame(() => nameRef.current?.focus());
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!cleanName || unitPriceCents === null || !validQuantity) {
      setError("Completa el nombre, precio y cantidad.");
      return;
    }
    if (!paymentMethod) {
      setError("Selecciona cómo pagaste el gasto.");
      paymentRef.current?.focus();
      return;
    }
    if (!category) {
      setError("Selecciona una categoría.");
      categoryRef.current?.focus();
      return;
    }
    if (!canSave) return;

    setSaving(true);
    setError("");
    try {
      validatePastDate(occurredDate);
      await onCreate({
        occurredDate,
        includedInOpeningBalance,
        name: cleanName,
        unitPriceCents,
        quantity: quantityNumber,
        category,
        currency: paymentMethod === "creditCard" ? currency : "DOP",
        paymentMethod,
        moneyAccountId: paymentMethod === "cash" ? CASH_ACCOUNT_ID : paymentMethod === "debit" || paymentMethod === "transfer" ? moneyAccountId : undefined,
        transferFeeCents: (paymentMethod === "transfer" || paymentMethod === "debit") && includeTransferFee ? transferFeeCents || 0 : undefined,
      });
      reset();
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo guardar en este dispositivo. El formulario se mantuvo intacto.");
    } finally {
      setSaving(false);
    }
  };

  const moveOnEnter = (
    event: KeyboardEvent<HTMLInputElement>,
    target: "price" | "quantity" | "payment",
  ) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (target === "price" && cleanName) priceRef.current?.focus();
    if (target === "quantity" && unitPriceCents !== null) quantityRef.current?.focus();
    if (target === "payment" && validQuantity) paymentRef.current?.focus();
  };

  return (
    <section className="capture-view" aria-labelledby="capture-title">
      <div className="capture-heading">
        <span className="eyebrow">Nuevo gasto</span>
        <h1 id="capture-title">¿Qué compraste?</h1>
      </div>

      <form className="capture-form" onSubmit={submit}>
        <label className="capture-field"><span>Fecha del gasto</span><input type="date" required max={toLocalDateKey()} value={occurredDate} onChange={event => setOccurredDate(event.target.value)} /></label>
        {occurredDate < toLocalDateKey() && <label className="checkbox-field"><input type="checkbox" checked={includedInOpeningBalance} onChange={e=>setIncludedInOpeningBalance(e.target.checked)} /><span><strong>Ya estaba incluido en el saldo inicial</strong><small>Solo para reconstruir gastos anteriores al inicio del seguimiento. Aparecerá en el historial sin descontar dinero otra vez.</small></span></label>}
        <label className="capture-field capture-name-field">
          <span>Nombre del gasto</span>
          <input
            ref={nameRef}
            type="text"
            autoComplete="off"
            enterKeyHint="next"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => moveOnEnter(event, "price")}
            placeholder="Ej. Domino Pizza"
          />
        </label>

        <div className={`progressive-field ${showPrice ? "revealed" : ""}`} aria-hidden={!showPrice}>
          {showPrice && (
            <label className="capture-field">
              <span>Precio unitario</span>
              <div className="money-input-wrap">
                <span aria-hidden="true">{paymentMethod === "creditCard" && currency === "USD" ? "US$" : "RD$"}</span>
                <input
                  ref={priceRef}
                  type="text"
                  inputMode="decimal"
                  enterKeyHint="next"
                  autoComplete="off"
                  value={price}
                  onChange={(event) => setPrice(event.target.value)}
                  onKeyDown={(event) => moveOnEnter(event, "quantity")}
                  placeholder="0.00"
                />
              </div>
            </label>
          )}
        </div>

        <div className={`progressive-field ${showQuantity ? "revealed" : ""}`} aria-hidden={!showQuantity}>
          {showQuantity && (
            <>
              <label className="capture-field quantity-field">
                <span>Cantidad</span>
                <input
                  ref={quantityRef}
                  type="number"
                  inputMode="numeric"
                  enterKeyHint="next"
                  min="1"
                  step="1"
                  value={quantity}
                  onChange={(event) => setQuantity(event.target.value)}
                  onKeyDown={(event) => moveOnEnter(event, "payment")}
                />
              </label>

              <label className="capture-field">
                <span>¿Cómo lo pagaste?</span>
                <select
                  ref={paymentRef}
                  value={paymentMethod}
                  onChange={(event) => {
                    const next = event.target.value as ExpensePaymentMethod;
                    setPaymentMethod(next);
                    if (next !== "creditCard") setCurrency("DOP");
                    if ((next === "debit" || next === "transfer") && !bankAccounts.some((account) => account.id === moneyAccountId)) setMoneyAccountId(bankAccounts[0]?.id || "");
                    if (next !== "transfer" && next !== "debit") { setIncludeTransferFee(false); setTransferFee(""); }
                  }}
                >
                  <option value="">Seleccionar forma de pago</option>
                  {(Object.keys(PAYMENT_METHOD_LABELS) as ExpensePaymentMethod[]).map((method) => (
                    <option value={method} key={method}>{PAYMENT_METHOD_LABELS[method]}</option>
                  ))}
                </select>
              </label>

              {(paymentMethod === "debit" || paymentMethod === "transfer") && <label className="capture-field"><span>Banco y cuenta</span><select value={moneyAccountId} onChange={(event) => setMoneyAccountId(event.target.value)}><option value="">Seleccionar cuenta</option>{bankAccounts.map((account) => <option value={account.id} key={account.id}>{moneyAccountLabel(account.id, data)} · Disponible {formatMoney(getMoneyAccountSpendableBalance(data, account.id))}</option>)}</select>{!bankAccounts.length && <small className="form-error">Agrega una cuenta en Más → Cuentas y productos.</small>}</label>}

              {paymentMethod === "creditCard" && (
                <>
                  <label className="capture-field">
                    <span>Moneda del cargo</span>
                    <select value={currency} onChange={(event) => setCurrency(event.target.value as ExpenseCurrency)}>
                      <option value="DOP">Pesos dominicanos (DOP)</option>
                      <option value="USD">Dólares estadounidenses (USD)</option>
                    </select>
                  </label>
                  {activeCardName
                    ? <p className="capture-card-note">Se agregará automáticamente a {activeCardName}. El efectivo se descontará cuando registres el pago de la tarjeta.</p>
                    : <p className="form-error" role="alert">Configura una tarjeta activa antes de registrar una compra con crédito.</p>}
                </>
              )}

              {(paymentMethod === "transfer" || paymentMethod === "debit") && (
                <div className="form-grid inline-finance-options">
                  <label className="checkbox-field"><input type="checkbox" checked={includeTransferFee} onChange={(event) => {
                    const checked = event.target.checked;
                    setIncludeTransferFee(checked);
                    setTransferFee(checked ? (suggestedFee / 100).toFixed(2) : "");
                  }} /><span><strong>Agregar comisión bancaria (incluye pago prioritario)</strong><small>Calcula {transferFeeRatePercent}% automáticamente; puedes editarla.</small></span></label>
                  {includeTransferFee && <label className="capture-field"><span>Comisión</span><div className="money-input-wrap"><span>RD$</span><input inputMode="decimal" value={transferFee} onChange={(event) => setTransferFee(event.target.value)} placeholder="0.00" /></div></label>}
                </div>
              )}

              <label className="capture-field">
                <span>Categoría</span>
                <select ref={categoryRef} value={category} onChange={(event) => setCategory(event.target.value)} required>
                  <option value="">Seleccionar categoría</option>
                  {EXPENSE_CATEGORIES.map((item) => <option value={item} key={item}>{item}</option>)}
                </select>
              </label>

              <div className="capture-total" aria-live="polite">
                <span>{transferFeeCents ? "Total con comisión" : "Total"}</span>
                <strong>{currency === "USD" && paymentMethod === "creditCard" ? `US$${(totalCents / 100).toLocaleString("es-DO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : formatMoney(totalCents + (transferFeeCents || 0))}</strong>
              </div>

              {paymentMethod === "cash" && <p className="capture-card-note">Se descontará de Efectivo{data.moneyAccounts[CASH_ACCOUNT_ID] ? ` · Disponible ${formatMoney(getMoneyAccountSpendableBalance(data, CASH_ACCOUNT_ID))}` : ". Configúralo primero en Cuentas y productos."}</p>}
              {(paymentMethod === "debit" || paymentMethod === "transfer") && moneyAccountId && <p className="capture-card-note">Se descontará de {moneyAccountLabel(moneyAccountId, data)}.</p>}

              <button className="button button-primary capture-submit" type="submit" disabled={!canSave}>
                {saving ? "Registrando…" : "Registrar gasto"}
              </button>
            </>
          )}
        </div>

        {error && <p className="form-error" role="alert">{error}</p>}
      </form>
    </section>
  );
}
