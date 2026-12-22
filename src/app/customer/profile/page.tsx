import React from "react";
import ProfileClient from "@/components/customer/ProfileClient";
import { createClient } from "@/lib/supabase/server";
import { normalizeProfile } from "@/lib/profile/normalize";
import { redirect } from "next/navigation";

export const metadata = {
  title: "Profile | YourPrinter",
  description: "Manage your YourPrinter student profile",
};

export default async function ProfilePage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  
  if (!user) {
    redirect("/auth/login");
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, role, full_name, phone, avatar_url")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    console.error("[ProfilePage] Failed to load SSR profile:", profileError.message);
  }

  const initialUser = normalizeProfile(profile, user);

  return <ProfileClient initialUser={initialUser} />;
}
