import "server-only";

import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";

import { query, withTransaction } from "@/lib/db";

export const PAYMENT_METHODS = ["cash", "bank", "upi", "cheque", "other"] as const;
export type BillPaymentMethod = (typeof PAYMENT_METHODS)[number];

export interface BillPaymentRow extends RowDataPacket {
  id: number;
  bill_id: number;
  amount: string;
  payment_date: string | null;
  payment_method: BillPaymentMethod | null;
  bank_id: number | null;
  upi_id: number | null;
  reference: string | null;
  notes: string | null;
}

export interface BillPaymentInput {
  amount: number;
  paymentDate: string;
  method: BillPaymentMethod;
  bankId: number | null;
  upiId: number | null;
  reference: string | null;
  notes: string | null;
}

/** A problem the admin can fix. Routes return its message with its status. */
export class BillPaymentError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "BillPaymentError";
    this.status = status;
  }
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const idOrNull = (value: unknown) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const textOrNull = (value: unknown, max: number) => {
  const text = typeof value === "string" ? value.trim().slice(0, max) : "";
  return text || null;
};

export function parsePaymentInput(body: Record<string, unknown>): BillPaymentInput {
  const amount = round2(Number(body.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw new BillPaymentError("Amount must be more than zero.");

  const paymentDate = typeof body.payment_date === "string" ? body.payment_date : "";
  if (!isCalendarDate(paymentDate)) throw new BillPaymentError("Enter the date the payment was received.");

  const method = body.method as BillPaymentMethod;
  if (!PAYMENT_METHODS.includes(method)) throw new BillPaymentError("Select a payment method.");

  return {
    amount,
    paymentDate,
    method,
    bankId: method === "bank" ? idOrNull(body.bank_id) : null,
    upiId: method === "upi" ? idOrNull(body.upi_id) : null,
    reference: textOrNull(body.reference, 100),
    notes: textOrNull(body.notes, 2000),
  };
}

export function listBillPayments(billId: number) {
  return query<BillPaymentRow[]>(
    `SELECT id, bill_id, amount, payment_date, payment_method, bank_id, upi_id, reference, notes
       FROM bill_payments WHERE bill_id = ?
      ORDER BY payment_date IS NULL DESC, payment_date ASC, id ASC`,
    [billId],
  );
}

/** Locks the bill so two payments saved at once cannot both fit the same balance. */
async function lockBill(conn: PoolConnection, billId: number) {
  const [rows] = await conn.query<RowDataPacket[]>(
    "SELECT id, total_amount, status FROM bills WHERE id = ? FOR UPDATE",
    [billId],
  );
  if (!rows.length) throw new BillPaymentError("Bill not found.", 404);
  return rows[0];
}

async function sumPayments(conn: PoolConnection, billId: number, exceptId = 0) {
  const [rows] = await conn.query<RowDataPacket[]>(
    "SELECT COALESCE(SUM(amount), 0) AS paid FROM bill_payments WHERE bill_id = ? AND id <> ?",
    [billId, exceptId],
  );
  return round2(Number(rows[0].paid));
}

async function assertFits(conn: PoolConnection, billId: number, total: number, amount: number, exceptId = 0) {
  const remaining = round2(total - (await sumPayments(conn, billId, exceptId)));
  if (amount > remaining) {
    throw new BillPaymentError(
      remaining > 0
        ? `Amount is more than the balance due (₹${remaining.toFixed(2)}).`
        : "This bill is already fully paid.",
    );
  }
}

/** Rewrites the totals kept on the bill from its payment rows. */
export async function syncBillTotals(conn: PoolConnection, billId: number) {
  const bill = await lockBill(conn, billId);
  const total = Number(bill.total_amount);
  const paid = await sumPayments(conn, billId);

  const paymentStatus = paid > 0 && paid >= total ? "paid" : paid > 0 ? "partial" : "unpaid";

  let status = bill.status as string;
  if (paymentStatus === "paid") {
    if (status !== "cancelled") status = "paid";
  } else if (status === "paid") {
    status = "sent";
  }

  const [latestRows] = await conn.query<BillPaymentRow[]>(
    `SELECT payment_date, payment_method, bank_id, upi_id, reference, notes
       FROM bill_payments WHERE bill_id = ?
      ORDER BY payment_date IS NULL ASC, payment_date DESC, id DESC LIMIT 1`,
    [billId],
  );
  const latest = latestRows[0];

  await conn.query(
    `UPDATE bills SET paid_amount = ?, payment_status = ?, status = ?,
            payment_date = ?, payment_method = ?, payment_bank_id = ?, payment_upi_id = ?,
            payment_reference = ?, payment_notes = ?
      WHERE id = ?`,
    [
      paid.toFixed(2), paymentStatus, status,
      latest?.payment_date ?? null, latest?.payment_method ?? null, latest?.bank_id ?? null, latest?.upi_id ?? null,
      latest?.reference ?? null, latest?.notes ?? null,
      billId,
    ],
  );

  return { paid_amount: paid, payment_status: paymentStatus, status };
}

export async function insertPayment(conn: PoolConnection, billId: number, input: BillPaymentInput) {
  await conn.query<ResultSetHeader>(
    `INSERT INTO bill_payments (bill_id, amount, payment_date, payment_method, bank_id, upi_id, reference, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [billId, input.amount, input.paymentDate, input.method, input.bankId, input.upiId, input.reference, input.notes],
  );
}

export function addBillPayment(billId: number, input: BillPaymentInput) {
  return withTransaction(async (conn) => {
    const bill = await lockBill(conn, billId);
    await assertFits(conn, billId, Number(bill.total_amount), input.amount);
    await insertPayment(conn, billId, input);
    // A client paying a bill means it reached them.
    await conn.query("UPDATE bills SET status = 'sent' WHERE id = ? AND status = 'draft'", [billId]);
    return syncBillTotals(conn, billId);
  });
}

export function updateBillPayment(billId: number, paymentId: number, input: BillPaymentInput) {
  return withTransaction(async (conn) => {
    const bill = await lockBill(conn, billId);
    await assertFits(conn, billId, Number(bill.total_amount), input.amount, paymentId);
    const [rows] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM bill_payments WHERE id = ? AND bill_id = ?",
      [paymentId, billId],
    );
    if (!rows.length) throw new BillPaymentError("Payment not found.", 404);
    await conn.query(
      `UPDATE bill_payments SET amount = ?, payment_date = ?, payment_method = ?, bank_id = ?, upi_id = ?,
              reference = ?, notes = ?
        WHERE id = ?`,
      [input.amount, input.paymentDate, input.method, input.bankId, input.upiId, input.reference, input.notes, paymentId],
    );
    return syncBillTotals(conn, billId);
  });
}

export function deleteBillPayment(billId: number, paymentId: number) {
  return withTransaction(async (conn) => {
    await lockBill(conn, billId);
    const [result] = await conn.query<ResultSetHeader>(
      "DELETE FROM bill_payments WHERE id = ? AND bill_id = ?",
      [paymentId, billId],
    );
    if (result.affectedRows === 0) throw new BillPaymentError("Payment not found.", 404);
    return syncBillTotals(conn, billId);
  });
}
