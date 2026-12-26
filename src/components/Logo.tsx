interface LogoProps {
  size?: number;
  className?: string;
}

export function Logo({ size = 36, className = '' }: LogoProps) {
  return (
    <svg
      className={`logo ${className}`}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      role="img"
      aria-label="BoomShare"
    >
      <rect width="48" height="48" rx="15" fill="var(--primary)" />
      <path
        d="M27.6 6.2 12.4 26.6h9.2l-1.5 15.2 15.5-20.7h-9.4l1.4-14.9Z"
        fill="var(--on-primary)"
      />
      <circle cx="36.5" cy="11.5" r="2.4" fill="var(--tertiary-container)" />
      <circle cx="40.5" cy="19" r="1.5" fill="var(--tertiary-container)" opacity="0.8" />
    </svg>
  );
}
