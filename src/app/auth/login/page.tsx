import { Suspense } from "react";
import { Metadata } from "next";
import { LoginForm } from "@/components/auth/LoginForm";
import AuthLoading from "@/app/auth/loading";

export const metadata: Metadata = {
  title: "Login | YourPrinter",
  description: "Login to your YourPrinter account",
};

export default function LoginPage() {
  return (
    <Suspense fallback={<AuthLoading />}>
      <LoginForm />
    </Suspense>
  );
}
