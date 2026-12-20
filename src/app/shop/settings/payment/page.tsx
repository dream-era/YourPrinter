import { PaymentSetupForm } from "@/components/shop/PaymentSetupForm";
import { redirect } from "next/navigation";
import { resolveUserShop } from "@/lib/auth/resolve-user-shop";

export default async function PaymentSetupPage() {
  const { shopId, isOwner } = await resolveUserShop();
  if (!isOwner) {
    redirect("/shop/orders");
  }

  return (
    <div className="max-w-4xl mx-auto py-10 px-6 font-sans min-h-screen">
      <div className="mb-10">
        <h1 className="text-3xl font-black tracking-tight text-slate-900 mb-2">Payment Setup</h1>
        <p className="text-slate-500 font-medium text-[15px]">
          Connect your Razorpay Business Account to securely receive payments from students.
        </p>
      </div>

      <PaymentSetupForm shopId={shopId} />
    </div>
  );
}
