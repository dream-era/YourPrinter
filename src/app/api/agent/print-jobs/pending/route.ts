/**
 * GET /api/agent/print-jobs/pending
 * Agent-authenticated (X-Agent-Key header). Returns queued jobs for this
 * agent's shop. The agent should poll this periodically (e.g. every 5-10s)
 * — polling was chosen over Realtime here specifically so agents never need
 * a Supabase key distributed to a shop PC, only their own scoped agent key.
 */

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { requireAgent } from "@/lib/auth/require-agent";
import { isOrderPrintable } from "@/lib/orders/visibility";

export async function GET(req: NextRequest) {
  const authResult = await requireAgent(req);
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const supabase = getServiceRoleClient();
  const { data: jobs, error } = await supabase
    .from("print_jobs")
    .select(
      `id, order_id, document_id, status, attempts, created_at,
       order:orders (status, paid_at, print_options),
       document:documents (original_filename, mime_type)`
    )
    .eq("shop_id", authResult.shopId)
    .eq("status", "queued")
    .order("created_at", { ascending: true });

  if (error) {
    return NextResponse.json({ error: "Failed to load print jobs" }, { status: 500 });
  }

  const printableJobs = (jobs ?? [])
    .filter((job) => {
      const orderRel = Array.isArray(job.order) ? job.order[0] : job.order;
      return orderRel ? isOrderPrintable(orderRel) : false;
    })
    .map((job) => {
      const orderRel = (Array.isArray(job.order) ? job.order[0] : job.order) as {
        status?: string;
        paid_at?: string | null;
        print_options?: { documents?: Array<Record<string, unknown>> } | null;
      } | null;
      const docRel = (Array.isArray(job.document) ? job.document[0] : job.document) as {
        original_filename?: string;
        mime_type?: string;
      } | null;
      const multiDocs = Array.isArray(orderRel?.print_options?.documents)
        ? orderRel!.print_options!.documents!
        : null;
      const documents =
        multiDocs && multiDocs.length > 0
          ? multiDocs
          : [
              {
                documentId: job.document_id,
                originalFilename: docRel?.original_filename || "Document",
                mimeType: docRel?.mime_type || "application/pdf",
              },
            ];
      return {
        ...job,
        documents,
      };
    });

  return NextResponse.json({ jobs: printableJobs });
}
