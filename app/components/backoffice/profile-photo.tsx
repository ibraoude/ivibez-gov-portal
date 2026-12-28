"use client";

// Employee profile photo: private 'employee-photos' bucket (migration
// 0008), object path {user_id}/{uuid}-{filename}, path stored in
// profiles.avatar_url. Viewing uses a 60-minute signed URL; legacy
// http(s) avatar_url values open/display directly. Same-org colleagues
// can read photos (team/employees lists); only the owner can write.

import { useEffect, useId, useRef, useState } from "react";
import { supabase, btnGhost, btnPrimary } from "@/app/components/backoffice/shared";

export const PHOTO_BUCKET = "employee-photos";
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024; // 5 MB, mirrors migration 0008

export function validatePhotoFile(file: File): string {
  if (!file.type.startsWith("image/")) return "Profile photo must be an image.";
  if (file.size > PHOTO_MAX_BYTES) return "Profile photo must be 5 MB or smaller.";
  if (file.size === 0) return "That photo file is empty.";
  return "";
}

export function initialsOf(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** Resolves a stored photo path to a signed URL (http values pass through). */
export function usePhotoUrl(photo: string | null | undefined): string | null {
  const [signed, setSigned] = useState<{ path: string; url: string | null }>({
    path: "",
    url: null,
  });
  const value = photo?.trim() ?? "";
  const isHttp = /^https?:\/\//i.test(value);
  useEffect(() => {
    if (!value || isHttp) return;
    let cancelled = false;
    supabase.storage
      .from(PHOTO_BUCKET)
      .createSignedUrl(value, 3600)
      .then(({ data }) => {
        if (!cancelled) setSigned({ path: value, url: data?.signedUrl ?? null });
      });
    return () => {
      cancelled = true;
    };
  }, [value, isHttp]);
  if (!value) return null;
  if (isHttp) return value;
  return signed.path === value ? signed.url : null;
}

/** Round photo with initials fallback. Alt text names the person. */
export function Avatar({
  name,
  photo,
  sizeClass = "h-10 w-10 text-sm",
}: {
  name: string | null | undefined;
  photo: string | null | undefined;
  sizeClass?: string;
}) {
  const url = usePhotoUrl(photo);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const failed = url !== null && failedUrl === url;
  if (url && !failed) {
    return (
      // Signed/private URLs: next/image optimization does not apply.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt={`Profile photo of ${name?.trim() || "employee"}`}
        className={`${sizeClass} shrink-0 rounded-full object-cover ring-1 ring-black/10`}
        onError={() => setFailedUrl(url)}
      />
    );
  }
  return (
    <span
      role="img"
      aria-label={`No profile photo for ${name?.trim() || "employee"}`}
      className={`${sizeClass} flex shrink-0 items-center justify-center rounded-full bg-[#0a1f44] font-bold text-white`}
    >
      <span aria-hidden="true">{initialsOf(name)}</span>
    </span>
  );
}

/**
 * Own-photo upload with preview-before-save and remove. Self-contained:
 * loads/saves profiles.avatar_url for the signed-in user. A missing
 * avatar_url column / bucket (migration 0008 not run yet) shows a clear
 * message instead of breaking the page.
 */
export function ProfilePhotoUpload({ name }: { name: string | null | undefined }) {
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const fileRef = useRef<HTMLInputElement>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase.auth.getUser();
      if (!data.user || cancelled) return;
      setUserId(data.user.id);
      // Separate query: before 0008 the column may not exist — ignore that
      // error here and let the upload attempt explain it.
      const { data: p } = await supabase
        .from("profiles")
        .select("avatar_url")
        .eq("id", data.user.id)
        .maybeSingle();
      if (!cancelled) setPhoto((p as { avatar_url?: string | null } | null)?.avatar_url ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview]
  );

  function onSelect(selected: File | null) {
    setNotice("");
    if (!selected) {
      setFile(null);
      setPreview(null);
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    const validationError = validatePhotoFile(selected);
    setError(validationError);
    if (validationError) {
      setFile(null);
      setPreview(null);
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    setFile(selected);
    setPreview(URL.createObjectURL(selected));
  }

  async function savePhoto() {
    if (!userId || !file || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    const safeName =
      file.name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^\.+/, "").slice(0, 80) || "photo";
    const path = `${userId}/${crypto.randomUUID()}-${safeName}`;
    const { error: uploadErr } = await supabase.storage
      .from(PHOTO_BUCKET)
      .upload(path, file, { upsert: false, contentType: file.type });
    if (uploadErr) {
      setBusy(false);
      setError(
        `Photo upload failed: ${uploadErr.message}. ` +
          "If this is the first photo upload, run supabase/migrations/0008 " +
          "(employee-photos bucket) in this database, then try again."
      );
      return;
    }
    const { data, error: saveErr } = await supabase
      .from("profiles")
      .update({ avatar_url: path })
      .eq("id", userId)
      .select("id");
    if (saveErr || !data || data.length === 0) {
      await supabase.storage.from(PHOTO_BUCKET).remove([path]);
      setBusy(false);
      setError(
        saveErr
          ? `Photo uploaded but could not be saved to your profile: ${saveErr.message}. ` +
              "Run supabase/migrations/0008 (profiles.avatar_url) in this database, then try again."
          : "Photo could not be saved: no profile row found for your login yet. Save your profile details first, then try again."
      );
      return;
    }
    // Replace: delete the previous stored photo (best effort).
    if (photo && !/^https?:\/\//i.test(photo)) {
      await supabase.storage.from(PHOTO_BUCKET).remove([photo]);
    }
    setPhoto(path);
    setFile(null);
    setPreview(null);
    if (fileRef.current) fileRef.current.value = "";
    setBusy(false);
    setNotice("Profile photo saved.");
  }

  async function removePhoto() {
    if (!userId || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    const { error: saveErr } = await supabase
      .from("profiles")
      .update({ avatar_url: null })
      .eq("id", userId);
    if (saveErr) {
      setBusy(false);
      setError(`Could not remove photo: ${saveErr.message}`);
      return;
    }
    if (photo && !/^https?:\/\//i.test(photo)) {
      await supabase.storage.from(PHOTO_BUCKET).remove([photo]);
    }
    setPhoto(null);
    setBusy(false);
    setNotice("Profile photo removed.");
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-4">
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={preview}
            alt={`Preview of new profile photo for ${name?.trim() || "you"}`}
            className="h-20 w-20 shrink-0 rounded-full object-cover ring-1 ring-black/10"
          />
        ) : (
          <Avatar name={name} photo={photo} sizeClass="h-20 w-20 text-2xl" />
        )}
        <div className="min-w-0 flex-1">
          <label htmlFor={inputId} className="block text-sm font-semibold text-[#0a1f44]">
            Profile photo
          </label>
          <input
            id={inputId}
            ref={fileRef}
            type="file"
            accept="image/*"
            aria-describedby={error ? `${hintId} ${errorId}` : hintId}
            aria-invalid={error ? true : undefined}
            className="mt-1 block min-h-11 w-full text-sm text-slate-700 file:mr-3 file:min-h-11 file:rounded file:border-0 file:bg-[#0a1f44] file:px-3 file:py-2 file:text-sm file:font-semibold file:text-white"
            onChange={(e) => onSelect(e.target.files?.[0] ?? null)}
          />
          <p id={hintId} className="mt-1 text-xs text-slate-500">
            Image up to 5 MB. Preview shows before you save. Visible to your
            organization in the portal.
          </p>
        </div>
      </div>
      {error && (
        <p id={errorId} role="alert" className="mt-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-2 text-sm text-emerald-800">
          {notice}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {file && (
          <>
            <button
              type="button"
              className={`${btnPrimary} min-h-11`}
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={savePhoto}
            >
              {busy ? "Uploading…" : "Save photo"}
            </button>
            <button
              type="button"
              className={`${btnGhost} min-h-11`}
              disabled={busy}
              onClick={() => onSelect(null)}
            >
              Cancel
            </button>
          </>
        )}
        {!file && photo && (
          <button
            type="button"
            className={`${btnGhost} min-h-11`}
            disabled={busy}
            onClick={removePhoto}
          >
            {busy ? "Removing…" : "Remove photo"}
          </button>
        )}
      </div>
    </div>
  );
}
