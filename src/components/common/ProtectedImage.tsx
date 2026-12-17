import { useEffect, useRef, useState } from 'react';
import { FileCheck2, ImageOff } from 'lucide-react';
import {
  extractDriveFileIdFromUrl,
  fetchFileFromDriveViaAppsScript,
  getDriveDirectViewUrl,
  isDriveStorageConfigured,
  isExternalHttpUrl,
} from '../../lib/driveStorage.ts';

interface ProtectedImageProps {
  src: string;
  token: string;
  alt: string;
  driveFileId?: string;
  className?: string;
  onClick?: () => void;
}

/**
 * Displays student handwriting images seamlessly from:
 * - data: / blob: URLs (Firestore fallback compressed images)
 * - Google Drive direct URLs (no-referrer) with automatic Apps Script fallback
 * - Internal protected /api/* routes (fetched with Authorization Bearer header)
 */
export function ProtectedImage({
  src,
  token,
  alt,
  driveFileId,
  className,
  onClick,
}: ProtectedImageProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const fallbackAttemptedRef = useRef(false);

  const resolvedDriveId = driveFileId || extractDriveFileIdFromUrl(src) || '';

  useEffect(() => {
    fallbackAttemptedRef.current = false;

    if (!src && !resolvedDriveId) {
      setObjectUrl(null);
      setFailed(false);
      return;
    }

    if (src.startsWith('data:') || src.startsWith('blob:')) {
      setFailed(false);
      setObjectUrl(src);
      return;
    }

    // External Google Drive / HTTPS URL: render directly first (never send Bearer token to external hosts!)
    if (resolvedDriveId || isExternalHttpUrl(src)) {
      setFailed(false);
      setObjectUrl(src || getDriveDirectViewUrl(resolvedDriveId));
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    setFailed(false);
    setObjectUrl(null);

    fetch(src, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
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
  }, [src, token, resolvedDriveId]);

  async function handleImgError() {
    if (resolvedDriveId && isDriveStorageConfigured() && !fallbackAttemptedRef.current) {
      fallbackAttemptedRef.current = true;
      try {
        const fetched = await fetchFileFromDriveViaAppsScript(resolvedDriveId);
        setFailed(false);
        setObjectUrl(fetched.dataUrl);
        return;
      } catch {
        // Fall through to failed state
      }
    }
    setFailed(true);
  }

  if (!src && !resolvedDriveId) {
    return (
      <div className="flex flex-col items-center justify-center gap-1.5 bg-slate-50 text-slate-600 p-4 rounded-lg border border-slate-200 min-h-[110px]">
        <FileCheck2 className="w-5 h-5 text-blue-700" />
        <span className="text-xs text-center leading-relaxed">
          {alt} — Ảnh bài làm đã được lưu an toàn trên hệ thống.
        </span>
      </div>
    );
  }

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
      onError={() => void handleImgError()}
      onClick={onClick}
      className={className}
    />
  );
}
