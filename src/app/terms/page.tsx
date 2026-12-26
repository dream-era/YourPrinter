import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/layout/Footer";
import { TERMS_VERSION, PAYMENT_EXPIRATION_MINUTES } from "@/lib/policies/constants";

export const metadata: Metadata = {
  title: "Terms & Conditions | YourPrinter",
  description: "Terms & Conditions governing student and print shop use of YourPrinter.",
};

const SECTIONS = [
  {
    title: "1. Platform Introduction",
    body: "YourPrinter is an online print-ordering platform operated at https://your-printer5.vercel.app that connects students and customers with independent local print shops.",
  },
  {
    title: "2. User Eligibility",
    body: "You must be legally capable of entering into a binding agreement in your jurisdiction (or using the platform with parent/guardian permission where required) and provide accurate account information.",
  },
  {
    title: "3. Account Registration",
    body: "Users must register with a valid email address or supported OAuth sign-in, maintain confidential login credentials, and accept the current Terms & Conditions and Privacy Policy.",
  },
  {
    title: "4. Student Responsibilities",
    body: "Students are responsible for verifying document formatting, page selection, print options, shop selection, and collecting printed orders within shop operating hours.",
  },
  {
    title: "5. Shop Owner Responsibilities",
    body: "Independent shop owners are responsible for accurate pricing configuration, maintaining active Razorpay merchant credentials, fulfilling paid accepted orders accurately, and managing authorized staff.",
  },
  {
    title: "6. Document Upload & Multi-Document Printing Policy",
    body: "Students may upload one or multiple documents in a single order. Each document is independently validated, page-counted, and priced according to its page count, copies, and printing options. Students should preview uploaded documents and verify their configuration before payment; corrupted or unsupported files may be rejected.",
  },
  {
    title: "7. Supported File Types & Size Restrictions",
    body: "YourPrinter supports PDF, DOCX, PPTX, and supported image files (PNG/JPEG/WebP) subject to server-side file validation, page counting, and archive decompression limits.",
  },
  {
    title: "8. Order Creation",
    body: "Creating an order reserves a pending-payment checkout record with server-calculated pricing. Creating a pending order does NOT mean payment is completed or that the shop has received the order.",
  },
  {
    title: "9. 30-Minute Unpaid-Order Expiration",
    body: `Unpaid pending orders expire after ${PAYMENT_EXPIRATION_MINUTES} minutes if authoritative payment reconciliation confirms no payment was captured. Expired orders cannot be paid and require creating a replacement order.`,
  },
  {
    title: "10. Payment Confirmation",
    body: "Only orders with verified Razorpay payment confirmation (signature, captured status, matching order ID, INR currency, and exact amount) transition to accepted and become visible to the selected shop.",
  },
  {
    title: "11. Delayed & Uncertain Payments",
    body: "If network or gateway delays occur, payment confirmation may take a short time. Do not initiate a duplicate payment while an order status is unconfirmed—check your order tracking page first.",
  },
  {
    title: "12. Payment Processing & Platform Fee (2%)",
    body: "Online payments are processed directly through each independent shop's connected Razorpay merchant account. A 2% customer-facing Platform Fee is applied to the printing subtotal, displayed separately before payment, and included in the server-calculated final payable amount. Razorpay payment processing charges, if applicable, are separate from the Platform Fee. The Platform Fee is not represented as GST or a government tax unless explicitly stated otherwise.",
  },
  {
    title: "13. Cancellation Policy",
    body: "Unpaid orders expire automatically after 30 minutes. Paid orders may only be cancelled in accordance with the shop's acceptance/printing stage as described in our Platform Policies.",
  },
  {
    title: "14. Refund Policy",
    body: "Where an eligible paid order is cancelled before completion or refunded by an authorized shop action, refunds are initiated back to the original payment method via Razorpay, subject to Razorpay settlement timelines.",
  },
  {
    title: "15. Printing & Collection",
    body: "Shops begin printing once a paid order is accepted (or automatically if 24/7 autoprint is enabled). Students should present their daily order number or receipt at the counter.",
  },
  {
    title: "16. Shop Relationship",
    body: "YourPrinter provides the software platform connecting students with independent printing shops. Each shop operates independently and is responsible for physical print quality, pricing, and counter handover.",
  },
  {
    title: "17. Platform Availability",
    body: "We aim to keep YourPrinter reliable, but temporary interruptions, maintenance windows, or third-party payment/storage outages may occur.",
  },
  {
    title: "18. Account Suspension",
    body: "We may suspend or restrict accounts involved in abuse, fraudulent payment manipulation, repeated unauthorized access attempts, or policy violations.",
  },
  {
    title: "19. Intellectual Property",
    body: "The YourPrinter software, branding, and interface remain the property of YourPrinter. Users retain ownership of the documents they upload.",
  },
  {
    title: "20. Limitation of Liability",
    body: "To the extent permitted by applicable law, YourPrinter is not liable for indirect or consequential losses resulting from third-party gateway outages, user upload errors, or independent shop fulfillment delays.",
  },
  {
    title: "21. Policy Changes",
    body: "We may update these Terms from time to time. Material updates will update the policy version date and may require renewed acceptance.",
  },
  {
    title: "22. Contact & Support",
    body: "For order-specific questions, contact the selected print shop listed on your order receipt. For platform or policy inquiries, reach out via the support channel configured in your account settings.",
  },
];

export default function TermsPage() {
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <main className="flex-1 max-w-4xl mx-auto w-full px-4 sm:px-6 py-10 sm:py-14">
        <div className="mb-8">
          <Link href="/" className="text-sm font-bold text-blue-600 hover:underline">
            ← Back to YourPrinter
          </Link>
          <h1 className="text-3xl sm:text-4xl font-black text-slate-900 mt-4">Terms &amp; Conditions</h1>
          <p className="text-sm text-slate-500 mt-2">
            Policy Version: <span className="font-semibold text-slate-700">{TERMS_VERSION}</span> ·{" "}
            <Link href="/privacy" className="text-blue-600 hover:underline">
              Privacy Policy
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
