import { ReactNode, useEffect, useState } from 'react';

interface MediaImageProps {
  src?: string | null;
  fallbackSrc?: string | null;
  alt: string;
  fallback: ReactNode;
}

export function MediaImage({ src, fallbackSrc, alt, fallback }: MediaImageProps) {
  const [stage, setStage] = useState<0 | 1 | 2>(0);

  useEffect(() => {
    setStage(0);
  }, [src, fallbackSrc]);

  if (stage === 0 && src) {
    return (
      <img
        src={src}
        alt={alt}
        loading="lazy"
        onError={() => {
          setStage(fallbackSrc && fallbackSrc !== src ? 1 : 2);
        }}
      />
    );
  }

  if (stage <= 1 && fallbackSrc && fallbackSrc !== src) {
    return (
      <img
        src={fallbackSrc}
        alt={alt}
        loading="lazy"
        onError={() => setStage(2)}
      />
    );
  }

  return <>{fallback}</>;
}
