import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, unauthorized } from "@/lib/admin-guard";
import { BillPaymentError, deleteBillPayment, parsePaymentInput, updateBillPayment } from "@/lib/bill-payments";

type Ctx = { params: Promise<{ id: string; paymentId: string }> };

async function readIds(params: Ctx["params"]) {
  const { id, paymentId } = await params;
  const ids = { billId: parseInt(id, 10), paymentId: parseInt(paymentId, 10) };
  return isNaN(ids.billId) || isNaN(ids.paymentId) ? null : ids;
}

// ── PATCH /api/admin/bills/[id]/payment/[paymentId] ───────────────────────────
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const admin = await requireAdmin();
  if (!admin) return unauthorized();

  const ids = await readIds(params);
  if (!ids) return NextResponse.json({ error: "Invalid ID." }, { status: 400 });

  try {
    const totals = await updateBillPayment(ids.billId, ids.paymentId, parsePaymentInput(await request.json()));
    return NextResponse.json({ success: true, ...totals });
  } catch (error) {
    if (error instanceof BillPaymentError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}

// ── DELETE /api/admin/bills/[id]/payment/[paymentId] ──────────────────────────
export async function DELETE(_: NextRequest, { params }: Ctx) {
  const admin = await requireAdmin();
  if (!admin) return unauthorized();

  const ids = await readIds(params);
  if (!ids) return NextResponse.json({ error: "Invalid ID." }, { status: 400 });

  try {
    const totals = await deleteBillPayment(ids.billId, ids.paymentId);
    return NextResponse.json({ success: true, ...totals });
  } catch (error) {
    if (error instanceof BillPaymentError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
