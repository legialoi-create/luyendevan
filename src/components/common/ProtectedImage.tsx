import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';

interface ProtectedImageProps {
  src: string;
  token: string;
  alt: string;
  className?: string;
  onClick?: () => void;
}

/**
 * Fetches protected submission images with Authorization Bearer header
 * so access tokens never appear in image URLs.
 */
export function ProtectedImage({ src, token, alt, className, onClick }: ProtectedImageProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let createdUrl: string | null = null;
    setFailed(false);
    setObjectUrl(null);

    fetch(src, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => {
        if (!res.ok) throw new Error('Image load failed');
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [src, token]);

  if (failed) {
    return (
      <div className="flex flex-col items-center justify-center gap-1.5 bg-slate-100 text-slate-500 p-4 rounded-lg border border-slate-200 min-h-[120px]">
        <ImageOff className="w-5 h-5" />
        <span className="text-xs text-center">Không thể tải ảnh bài làm</span>
      </div>
    );
  }

  if (!objectUrl) {
    return (
      <div className="animate-pulse bg-slate-100 rounded-lg min-h-[120px] w-full border border-slate-200" />
    );
  }

  return (
    <img
      src={objectUrl}
      alt={alt}
      referrerPolicy="no-referrer"
      onClick={onClick}
      className={className}
    />
  );
}
