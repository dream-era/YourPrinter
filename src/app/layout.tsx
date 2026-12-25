import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const plusJakartaSans = Plus_Jakarta_Sans({ 
  subsets: ["latin"],
  variable: "--font-sans",
});

export const viewport: Viewport = {
  themeColor: "#2A5BE9",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "YourPrinter - Print made simple, anywhere.",
  description: "Upload your documents, customize print settings, pay online, and pick them up from trusted print shops near you.",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "YourPrinter",
    statusBarStyle: "default",
    startupImage: ["/splash-launch.jpg"],
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
  },
};

import { Toaster } from "sonner";
import { QueryProvider } from "@/components/providers/QueryProvider";
import { PwaProvider } from "@/components/pwa/PwaProvider";

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${plusJakartaSans.variable} font-sans`}>
      <body className="antialiased bg-gray-50">
        <PwaProvider>
          <QueryProvider>{children}</QueryProvider>
        </PwaProvider>
        <Toaster position="top-center" richColors />
      </body>
    </html>
  );
}
