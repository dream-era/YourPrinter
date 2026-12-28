export default function Loading() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading shop workspace"
      className="min-h-[100dvh] w-full bg-[#F8FAFC] p-4 md:p-8 animate-pulse"
    >
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="h-12 bg-white rounded-2xl border border-slate-200/80" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="h-24 bg-white rounded-3xl border border-slate-200/80" />
          <div className="h-24 bg-white rounded-3xl border border-slate-200/80" />
          <div className="h-24 bg-white rounded-3xl border border-slate-200/80" />
        </div>
        <div className="h-40 bg-white rounded-3xl border border-slate-200/80" />
      </div>
    </div>
  );
}
