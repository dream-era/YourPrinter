import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/layout/Footer";
import {
  CURRENT_POLICY_VERSION,
  PAYMENT_EXPIRATION_MINUTES,
  EXPIRED_DOC_GRACE_HOURS,
  COMPLETED_DOC_RETENTION_DAYS,
} from "@/lib/policies/constants";

export const metadata: Metadata = {
  title: "Platform Policies | YourPrinter",
  description: "Refund, cancellation, document retention, acceptable use, shop, student, expiration, and notification policies.",
};

const POLICIES = [
  {
    title: "A. Refund Policy",
    body: "Refunds are processed on the shop's connected Razorpay account when an eligible paid order is cancelled prior to completion or refunded by an authorized shop operator/owner. Settlement timing depends on Razorpay and the customer's bank.",
  },
  {
    title: "B. Cancellation Policy",
    body: "Unpaid orders expire automatically after 30 minutes. Paid orders may be cancelled through supported shop or student cancellation flows depending on print progress.",
  },
  {
    title: "C. Document Retention Policy (Configurable / Pending Final Owner Sign-Off)",
    body: `Proposed defaults: completed/cancelled order documents are cleaned up after ${COMPLETED_DOC_RETENTION_DAYS} days (configured via DOCUMENT_RETENTION_DAYS) unless an open dispute or active/processed refund exists; expired unpaid order documents are retained for a ${EXPIRED_DOC_GRACE_HOURS}-hour grace period before B2 versioned deletion and soft-deletion.`,
  },
  {
    title: "D. Acceptable Use Policy",
    body: "Users may not upload illegal, harmful, or unauthorized copyrighted material, attempt cross-tenant access, probe rate limits, or bypass payment verification.",
  },
  {
    title: "E. Shop Owner Policy",
    body: "Shop owners must maintain accurate pricing and active Razorpay credentials, safeguard staff PINs and agent keys, and fulfill verified paid orders promptly.",
  },
  {
    title: "F. Student Policy",
    body: "Students must review print options and totals before paying, avoid duplicate payments while confirmation is pending, and collect completed prints using their daily order number.",
  },
  {
    title: "G. Payment, Platform Fee (2%) & Order Expiration Policy",
    body: `A ${2}% Platform Fee is applied to the applicable printing subtotal, displayed separately before checkout, and included in the server-calculated final payable amount (separate from any Razorpay processing fees). Pending orders have ${PAYMENT_EXPIRATION_MINUTES} minutes to complete payment. Unpaid orders are never visible to shops and transition to expired only after authoritative Razorpay reconciliation confirms no payment was captured.`,
  },
  {
    title: "H. Notification Policy",
    body: "Shop teams receive new-order notifications only after payment is confirmed. Students receive payment, printing, ready, completion, cancellation, and expiration updates in-app and via optional Web Push.",
  },
];

export default function PoliciesPage() {
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <main className="flex-1 max-w-4xl mx-auto w-full px-4 sm:px-6 py-10 sm:py-14">
        <div className="mb-8">
          <Link href="/" className="text-sm font-bold text-blue-600 hover:underline">
            ← Back to YourPrinter
          </Link>
          <h1 className="text-3xl sm:text-4xl font-black text-slate-900 mt-4">Platform Policies</h1>
          <p className="text-sm text-slate-500 mt-2">
            Version: <span className="font-semibold text-slate-700">{CURRENT_POLICY_VERSION}</span> ·{" "}
            <Link href="/terms" className="text-blue-600 hover:underline">
              Terms &amp; Conditions
            </Link>{" "}
            ·{" "}
            <Link href="/privacy" className="text-blue-600 hover:underline">
              Privacy Policy
            </Link>
          </p>
        </div>

        <div className="bg-white rounded-3xl border border-slate-200 shadow-xs p-6 sm:p-10 space-y-6">
          {POLICIES.map((p) => (
            <section key={p.title} className="space-y-1.5">
              <h2 className="text-lg font-extrabold text-slate-900">{p.title}</h2>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed">{p.body}</p>
            </section>
          ))}
        </div>
      </main>
      <Footer />
    </div>
  );
}
