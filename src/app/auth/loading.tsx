export default function AuthLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading authentication page"
      className="min-h-[100dvh] w-full bg-[#F8FAFC] flex items-center justify-center p-4 sm:p-6"
    >
      <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200/80 p-6 sm:p-8 shadow-sm space-y-6 animate-pulse">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-100" />
          <div className="space-y-1.5 flex-1">
            <div className="h-4 w-32 bg-slate-200 rounded-full" />
            <div className="h-3 w-24 bg-slate-100 rounded-full" />
          </div>
        </div>
        <div className="space-y-2">
          <div className="h-7 w-48 bg-slate-200 rounded-xl" />
          <div className="h-4 w-64 bg-slate-100 rounded-lg" />
        </div>
        <div className="space-y-4 pt-2">
          <div className="h-12 w-full bg-slate-100 rounded-2xl" />
          <div className="h-12 w-full bg-slate-100 rounded-2xl" />
          <div className="h-12 w-full bg-blue-600/20 rounded-2xl" />
        </div>
      </div>
    </div>
  );
}
