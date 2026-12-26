import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/layout/Footer";
import {
  PRIVACY_VERSION,
  EXPIRED_DOC_GRACE_HOURS,
  COMPLETED_DOC_RETENTION_DAYS,
} from "@/lib/policies/constants";

export const metadata: Metadata = {
  title: "Privacy Policy | YourPrinter",
  description: "How YourPrinter collects, stores, processes, and protects your data.",
};

const SECTIONS = [
  {
    title: "1. Information Collected",
    body: "We collect your name, email address, optional phone number, account role, shop details (for shop owners), order metadata, Razorpay payment references, uploaded print documents, Web Push subscriptions, and technical/security audit logs.",
  },
  {
    title: "2. Why Information Is Collected",
    body: "Data is collected solely to authenticate accounts, calculate print pricing, route verified paid orders to your selected shop, deliver order status notifications, and prevent fraud or unauthorized access.",
  },
  {
    title: "3. Sharing With Selected Printing Shops",
    body: "Only after authoritative payment verification succeeds are your order details, name/contact details, and uploaded document made accessible to the specific shop you selected (and its authorized staff/print agent).",
  },
  {
    title: "4. Payment Information Processing",
    body: "Payments are processed through Razorpay on the selected shop's merchant account. YourPrinter stores order IDs, payment IDs, amounts, and verification statuses, and never stores raw card numbers or UPI credentials.",
  },
  {
    title: "5. Supabase Database Storage",
    body: "User profiles, shops, orders, notification preferences, and audit records are stored in PostgreSQL via Supabase with Row-Level Security (RLS) policies.",
  },
  {
    title: "6. Backblaze B2 Document Storage & Preview",
    body: "Uploaded print files are stored in private Backblaze B2 storage and accessed only through short-lived, authenticated signed URLs for the document owner's preview or (after payment confirmation) the selected shop's fulfillment.",
  },
  {
    title: "7. Vercel Application Hosting",
    body: "The web application and API routes run on Vercel serverless infrastructure, which processes standard HTTP request logs for availability and security.",
  },
  {
    title: "8. Upstash Redis Usage",
    body: "Upstash Redis is used for rate limiting, abuse prevention, and short-lived operational caches (such as shop membership checks).",
  },
  {
    title: "9. Push Notifications",
    body: "If you enable notifications, browser push subscription endpoints and keys are stored to send real-time order and payment updates across your registered devices.",
  },
  {
    title: "10. Data Retention",
    body: `Completed and cancelled order documents are scheduled for retention cleanup after ${COMPLETED_DOC_RETENTION_DAYS} days (configurable via DOCUMENT_RETENTION_DAYS), unless an open dispute or active refund requires preservation. Unpaid expired order documents have a ${EXPIRED_DOC_GRACE_HOURS}-hour grace period before automated cleanup.`,
  },
  {
    title: "11. Document Deletion",
    body: "Automated cleanup deletes all Backblaze B2 object versions first and marks the document record soft-deleted (clearing its storage path) while preserving non-file order audit metadata.",
  },
  {
    title: "12. User Access & Deletion Requests",
    body: "You can view your profile, order history, and notification preferences in your account settings, and request account or data deletion through your shop/platform support contact.",
  },
  {
    title: "13. Security Measures",
    body: "We enforce HTTPS transport, server-side authorization checks, encrypted merchant payment secrets (AES-256-GCM), atomic database locking, and fail-closed rate limiting on sensitive login flows.",
  },
  {
    title: "14. Third-Party Services",
    body: "YourPrinter relies on Supabase, Backblaze B2, Razorpay, Vercel, and Upstash Redis to operate. Each provider processes only the data required for its role.",
  },
  {
    title: "15. Cookies & Sessions",
    body: "Essential HTTP cookies and browser storage are used to maintain authenticated sessions, staff shift tokens, and checkout recovery state.",
  },
  {
    title: "16. Children's Privacy & Eligibility",
    body: "YourPrinter is intended for students and business operators eligible to use online payment services under applicable law.",
  },
  {
    title: "17. Privacy Contact Details",
    body: "For privacy inquiries or data access/deletion requests, use the support contact listed in your account settings or contact the shop associated with your order.",
  },
];

export default function PrivacyPage() {
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <main className="flex-1 max-w-4xl mx-auto w-full px-4 sm:px-6 py-10 sm:py-14">
        <div className="mb-8">
          <Link href="/" className="text-sm font-bold text-blue-600 hover:underline">
            ← Back to YourPrinter
          </Link>
          <h1 className="text-3xl sm:text-4xl font-black text-slate-900 mt-4">Privacy Policy</h1>
          <p className="text-sm text-slate-500 mt-2">
            Policy Version: <span className="font-semibold text-slate-700">{PRIVACY_VERSION}</span> ·{" "}
            <Link href="/terms" className="text-blue-600 hover:underline">
              Terms &amp; Conditions
            </Link>{" "}
            ·{" "}
            <Link href="/policies" className="text-blue-600 hover:underline">
              Platform Policies
            </Link>
          </p>
        </div>

        <div className="bg-white rounded-3xl border border-slate-200 shadow-xs p-6 sm:p-10 space-y-6">
          {SECTIONS.map((section) => (
            <section key={section.title} className="space-y-1.5">
              <h2 className="text-lg font-extrabold text-slate-900">{section.title}</h2>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed">{section.body}</p>
            </section>
          ))}
        </div>
      </main>
      <Footer />
    </div>
  );
}
