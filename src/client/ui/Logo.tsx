interface LogoProps {
  size?: number
  className?: string
}

/** The app icon (same drawing as public/favicon.svg). */
export function Logo({ size = 52, className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="64" height="64" rx="15" fill="#2d6a4a" />
      <path d="M19 25h26l-2.2 21.2A4 4 0 0 1 38.8 50H25.2a4 4 0 0 1-4-3.8z" fill="#f6f5f1" />
      <path
        d="M25.5 25v-3.2a6.5 6.5 0 0 1 13 0V25"
        fill="none"
        stroke="#f6f5f1"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      <path
        d="m26.5 37.5 4 4 8-8.5"
        fill="none"
        stroke="#2d6a4a"
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
