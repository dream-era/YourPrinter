export default function RootLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading YourPrinter"
      className="min-h-[100dvh] w-full bg-[#F8FAFC] flex flex-col items-center justify-center px-4 py-10"
    >
      <div className="w-full max-w-md flex flex-col items-center text-center space-y-6">
        <div className="relative flex items-center justify-center w-20 h-20">
          <div className="absolute inset-0 border-4 border-blue-100 rounded-full" />
          <div className="absolute inset-0 border-4 border-[#2563EB] border-t-transparent rounded-full animate-spin" />
          <span className="font-black text-[#2563EB] text-sm tracking-wider">YP</span>
        </div>
        <div className="space-y-1.5">
          <p className="text-base font-bold text-slate-900">Loading YourPrinter</p>
          <p className="text-xs sm:text-sm text-slate-500">
            Preparing your workspace…
          </p>
        </div>
        <div className="w-full bg-white rounded-3xl border border-slate-200/80 p-5 space-y-3 animate-pulse shadow-xs">
          <div className="h-4 w-2/3 bg-slate-200 rounded-full mx-auto" />
          <div className="h-10 w-full bg-slate-100 rounded-2xl" />
          <div className="h-10 w-5/6 bg-slate-100 rounded-2xl mx-auto" />
        </div>
      </div>
    </div>
  );
}
