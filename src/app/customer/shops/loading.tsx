export default function CustomerShopsLoading() {
  return (
    <div className="min-h-screen bg-[#E9F0FF]/40 p-4 md:p-8 animate-pulse">
      <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 space-y-4">
          <div className="h-12 bg-white rounded-2xl border border-slate-200" />
          <div className="h-32 bg-blue-600/15 rounded-3xl" />
          <div className="h-28 bg-white rounded-3xl border border-slate-200" />
          <div className="h-28 bg-white rounded-3xl border border-slate-200" />
        </div>
        <div className="hidden lg:block lg:col-span-7 h-[calc(100vh-4rem)] bg-white/70 rounded-3xl border border-slate-200" />
      </div>
    </div>
  );
}
