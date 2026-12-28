export default function ProtectedLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading"
      className="flex min-h-[50vh] flex-col items-center justify-center gap-4 text-slate-500"
    >
      <span
        aria-hidden="true"
        className="h-10 w-10 animate-spin rounded-full border-4 border-slate-300 border-t-emerald-700"
      />
      <p className="text-sm font-medium">Loading…</p>
    </div>
  );
}
