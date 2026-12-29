import { createClient } from "@/lib/supabase/client";
import { notifyStatusEmail } from "@/lib/email/notify-client";

// Completion review actions (admin org-wide, manager assigned-contract).
// Contract reads/writes go through contracts_visible: final_amount is
// present for admin/manager, masked for members (who cannot reach the
// review pages), and the view write trigger re-checks assignment.
// .select("id") on updates proves a row changed instead of silently
// matching 0 rows.

export async function approveSubmission(
  submissionId: string,
  contractId: string,
  userId: string,
  userEmail: string,
  reviewNote?: string
) {
  const supabase = createClient();
  const now = new Date().toISOString();

  const { error: submissionError } = await supabase
    .from("contract_completion_submissions")
    .update({
      status: "approved",
      admin_review_notes: reviewNote || null,
      reviewed_at: now,
      reviewed_by: userId,
    })
    .eq("id", submissionId);

  if (submissionError) throw submissionError;

  const { data: approvedRows, error: contractError } = await supabase
    .from("contracts_visible")
    .update({
      completion_status: "approved",
      admin_status: "approved",
      admin_reviewed_at: now,
      admin_reviewed_by: userId,
      approved_for_payment: true,
      payment_status: "pending",
      updated_at: now,
    })
    .eq("id", contractId)
    .select("id");

  if (contractError) throw contractError;
  if (!approvedRows?.length) {
    throw new Error("Contract not found or not assigned to you");
  }

  /* CREATE PAYMENT RECORD */

  console.log("Creating payment for contract:", contractId);

  const { data: contract } = await supabase
    .from("contracts_visible")
    .select("id, vendor_id, agreed_payout_amount")
    .eq("id", contractId)
    .single();

  if (!contract) {
    throw new Error("Contract not found");
  }

  const { data: existingPayment } = await supabase
    .from("contract_payments")
    .select("id")
    .eq("contract_id", contractId)
    .maybeSingle();

  if (!existingPayment && contract.agreed_payout_amount == null) {
    // 0034: never fall back to the contract total — the contractor
    // reads their own payment row. Admin must set contractor cost /
    // assignment payout first.
    throw new Error(
      "Set the contractor cost / assignment payout on the contract before approving payment — the payment amount is the contractor's agreed payout, not the contract total."
    );
  }
  if (!existingPayment) {
    const { error: paymentError } = await supabase
      .from("contract_payments")
      .insert({
        contract_id: contract.id,
        vendor_id: contract.vendor_id,
        amount: contract.agreed_payout_amount,
        payment_status: "pending"
      });

    if (paymentError) {
      console.error("Payment creation failed:", paymentError);
      throw paymentError;
    }

    console.log("Payment successfully created");
  }

  // Email the vendor the completion decision (no amount).
  notifyStatusEmail("contract_completion", contractId);

  /* ACTIVITY LOG */

  await supabase.from("contract_activity").insert({
    contract_id: contractId,
    actor_id: userId,
    actor_email: userEmail,
    activity_type: "admin_approved",
    note: reviewNote || null,
  });
}


export async function requestRevision(
  submissionId: string,
  contractId: string,
  userId: string,
  userEmail: string,
  reviewNote?: string
) {
  const supabase = createClient();
  const now = new Date().toISOString();

  const { error: submissionError } = await supabase
    .from("contract_completion_submissions")
    .update({
      status: "needs_revision",
      admin_review_notes: reviewNote || null,
      reviewed_at: now,
      reviewed_by: userId,
    })
    .eq("id", submissionId);

  if (submissionError) throw submissionError;

  const { data: revisedRows, error: contractError } = await supabase
    .from("contracts_visible")
    .update({
      completion_status: "needs_revision",
      admin_status: "needs_revision",
      admin_reviewed_at: now,
      admin_reviewed_by: userId,
      approved_for_payment: false,
      payment_status: "unpaid",
      updated_at: now,
    })
    .eq("id", contractId)
    .select("id");

  if (contractError) throw contractError;
  if (!revisedRows?.length) {
    throw new Error("Contract not found or not assigned to you");
  }

  // Email the vendor that revision is needed (no amount).
  notifyStatusEmail("contract_completion", contractId);

  await supabase.from("contract_activity").insert({
    contract_id: contractId,
    actor_id: userId,
    actor_email: userEmail,
    activity_type: "admin_requested_revision",
    note: reviewNote || null,
  });
}