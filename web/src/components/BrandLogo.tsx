import { useId } from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
}

export function BrandLogo({ size = 30, className }: BrandLogoProps) {
  const uid = useId().replace(/:/g, '');
  const bgId = `et-bg-${uid}`;
  const arcId = `et-arc-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      className={className}
      style={{ display: 'block', flexShrink: 0 }}
    >
      <defs>
        <linearGradient id={bgId} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#14b8a6" />
          <stop offset="52%" stopColor="#0f766e" />
          <stop offset="100%" stopColor="#0b4f4a" />
        </linearGradient>
        <linearGradient id={arcId} x1="12" y1="14" x2="52" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#99f6e4" />
          <stop offset="100%" stopColor="#5eead4" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="16" fill={`url(#${bgId})`} />
      <rect x="3" y="3" width="58" height="58" rx="15" stroke="#ffffff" strokeOpacity="0.16" strokeWidth="2" />
      <path
        d="M25.5 49.85 A19 19 0 1 1 50.93 33.66"
        stroke={`url(#${arcId})`}
        strokeWidth="4.5"
        strokeLinecap="round"
      />
      <path
        d="M26.6 22.8 C25.5 22.15 24.2 22.9 24.2 24.15 L24.2 39.85 C24.2 41.1 25.5 41.85 26.6 41.2 L40.1 33.35 C41.15 32.75 41.15 31.25 40.1 30.65 Z"
        fill="#ffffff"
      />
      <path
        d="M36.8 46.6 L42.2 51.6 L52.6 40.4"
        stroke="#ccfbf1"
        strokeWidth="4.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
