"use client";

import React from "react";

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "system-ui, -apple-system, sans-serif", backgroundColor: "#F8FAFC", color: "#0F172A" }}>
        <main
          role="alert"
          style={{
            minHeight: "100dvh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
        >
          <div
            style={{
              maxWidth: "420px",
              width: "100%",
              backgroundColor: "#FFFFFF",
              borderRadius: "24px",
              border: "1px solid #E2E8F0",
              padding: "28px 24px",
              textAlign: "center",
              boxShadow: "0 4px 20px rgba(15, 23, 42, 0.06)",
            }}
          >
            <h1 style={{ fontSize: "20px", fontWeight: 800, margin: "0 0 8px" }}>
              YourPrinter hit an unexpected error
            </h1>
            <p style={{ fontSize: "14px", color: "#475569", margin: "0 0 20px", lineHeight: 1.5 }}>
              Please retry or reload the page. Your orders and account remain safe.
            </p>
            <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => reset()}
                style={{
                  flex: 1,
                  minHeight: "44px",
                  borderRadius: "14px",
                  border: "none",
                  backgroundColor: "#2563EB",
                  color: "#FFFFFF",
                  fontWeight: 700,
                  fontSize: "14px",
                  cursor: "pointer",
                  padding: "0 16px",
                }}
              >
                Try Again
              </button>
              <button
                type="button"
                onClick={() => window.location.assign("/")}
                style={{
                  flex: 1,
                  minHeight: "44px",
                  borderRadius: "14px",
                  border: "1px solid #CBD5E1",
                  backgroundColor: "#F8FAFC",
                  color: "#0F172A",
                  fontWeight: 700,
                  fontSize: "14px",
                  cursor: "pointer",
                  padding: "0 16px",
                }}
              >
                Go Home
              </button>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
