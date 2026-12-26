// Small inline icons. They are decorative: the button around them carries the name.

const common = {
  width: 22,
  height: 22,
  viewBox: '0 0 24 24',
  focusable: false,
} as const

export function MoreIcon() {
  return (
    <svg aria-hidden="true" {...common} fill="currentColor">
      <circle cx="5" cy="12" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="19" cy="12" r="2" />
    </svg>
  )
}

export function PlusIcon() {
  return (
    <svg
      aria-hidden="true"
      {...common}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  )
}

export function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      {...common}
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ transform: open ? 'rotate(90deg)' : undefined }}
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  )
}

export function BackIcon() {
  return (
    <svg
      aria-hidden="true"
      {...common}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m15 5-7 7 7 7" />
    </svg>
  )
}

export function ForwardIcon() {
  return (
    <svg
      aria-hidden="true"
      {...common}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m9 5 7 7-7 7" />
    </svg>
  )
}

export function SearchIcon() {
  return (
    <svg
      aria-hidden="true"
      {...common}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
    >
      <circle cx="11" cy="11" r="6" />
      <path d="m15.5 15.5 4 4" />
    </svg>
  )
}
