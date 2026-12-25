import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Ensures at most one active print job (`queued`, `claimed`, `printing`) exists
 * for an order while allowing new jobs after prior `failed` or `completed` jobs.
 */
export async function ensureActivePrintJob(
  supabase: SupabaseClient,
  params: {
    orderId: string;
    shopId: string;
    documentId: string;
  }
): Promise<{ created: boolean; jobId?: string; error?: string }> {
  const selectChain = supabase
    .from("print_jobs")
    .select("id")
    .eq("order_id", params.orderId)
    .in("status", ["queued", "claimed", "printing"]);

  const lookupRes =
    typeof (selectChain as { limit?: unknown }).limit === "function"
      ? await (
          selectChain as unknown as {
            limit: (n: number) => {
              maybeSingle: () => Promise<{
                data: { id?: string } | null;
                error: { message: string } | null;
              }>;
            };
          }
        )
          .limit(1)
          .maybeSingle()
      : await (selectChain as unknown as Promise<{
          data: Array<{ id?: string }> | { id?: string } | null;
          error: { message: string } | null;
        }>);

  if (lookupRes.error) {
    return { created: false, error: lookupRes.error.message };
  }

  const existingRow = Array.isArray(lookupRes.data)
    ? lookupRes.data[0]
    : lookupRes.data;
  if (existingRow?.id) {
    return { created: false, jobId: existingRow.id };
  }

  const { error: insertError } = await supabase.from("print_jobs").insert({
    order_id: params.orderId,
    shop_id: params.shopId,
    document_id: params.documentId,
    status: "queued",
  });

  if (insertError) {
    // PostgreSQL unique violation from uq_print_jobs_active_order under concurrent inserts
    if (insertError.code === "23505") {
      return { created: false };
    }
    return { created: false, error: insertError.message };
  }

  return { created: true };
}
