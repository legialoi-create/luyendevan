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
  status?: string;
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
  status,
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

    // External Google Drive / HTTPS URL: render thumbnail directly first (never send Bearer token to external hosts!)
    if (resolvedDriveId || isExternalHttpUrl(src)) {
      setFailed(false);
      const isDriveHtmlView =
        Boolean(resolvedDriveId) &&
        (!src || /drive\.google\.com\/(?:file\/d\/|open\?)/i.test(src));
      setObjectUrl(isDriveHtmlView ? getDriveDirectViewUrl(resolvedDriveId) : src);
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
    const isCleanedConfirmed = status === 'confirmed';
    return (
      <div
        className={`flex flex-col items-center justify-center gap-1.5 p-4 rounded-lg border min-h-[110px] ${
          isCleanedConfirmed
            ? 'bg-slate-50 text-slate-600 border-slate-200'
            : 'bg-amber-50 text-amber-900 border-amber-200'
        }`}
      >
        <FileCheck2
          className={`w-5 h-5 ${isCleanedConfirmed ? 'text-slate-500' : 'text-amber-700'}`}
        />
        <span className="text-xs text-center leading-relaxed">
          {isCleanedConfirmed
            ? `${alt} — Ảnh bài làm đã được dọn gọn sau khi chốt điểm.`
            : `${alt} — Thiếu dữ liệu ảnh trên Google Drive / Firebase (tệp ảnh chưa kịp tải lên khi học sinh nộp bài).`}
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
