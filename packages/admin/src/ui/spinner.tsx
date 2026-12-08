export function Spinner({ label }: { label: string }) {
  return (
    <span role="status" className="inline-flex items-center">
      <span
        aria-hidden="true"
        className="hidden size-3.5 rounded-full border-2 border-current border-t-transparent motion-safe:inline-block motion-safe:animate-spin"
      />
      <span className="sr-only motion-reduce:not-sr-only">{label}</span>
    </span>
  )
}
