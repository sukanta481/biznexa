import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, unauthorized } from "@/lib/admin-guard";
import { addBillPayment, BillPaymentError, listBillPayments, parsePaymentInput } from "@/lib/bill-payments";

type Ctx = { params: Promise<{ id: string }> };

// ── GET /api/admin/bills/[id]/payment ─────────────────────────────────────────
export async function GET(_: NextRequest, { params }: Ctx) {
  const admin = await requireAdmin();
  if (!admin) return unauthorized();

  const id = parseInt((await params).id, 10);
  if (isNaN(id)) return NextResponse.json({ error: "Invalid ID." }, { status: 400 });

  return NextResponse.json({ payments: await listBillPayments(id) });
}

// ── POST /api/admin/bills/[id]/payment ────────────────────────────────────────
export async function POST(request: NextRequest, { params }: Ctx) {
  const admin = await requireAdmin();
  if (!admin) return unauthorized();

  const id = parseInt((await params).id, 10);
  if (isNaN(id)) return NextResponse.json({ error: "Invalid ID." }, { status: 400 });

  try {
    const totals = await addBillPayment(id, parsePaymentInput(await request.json()));
    return NextResponse.json({ success: true, ...totals }, { status: 201 });
  } catch (error) {
    if (error instanceof BillPaymentError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
