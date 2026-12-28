// Organization logo upload helper, shared by the create-organization page
// and the organizations directory. Bucket 'org-logos' is PUBLIC read
// (logos are shown to clients/visitors) with write policies in migration
// 0008: platform admin, or owner/admin/manager of the org whose id is the
// first path folder ({org_id}/{uuid}-{filename}). organizations.logo_url
// stores the public URL.

export const LOGO_BUCKET = "org-logos";
export const LOGO_MAX_BYTES = 2 * 1024 * 1024; // 2 MB, mirrors migration 0008
export const LOGO_ACCEPT = "image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg";

const LOGO_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

export function validateLogoFile(file: File): string {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const typeOk =
    file.type in LOGO_TYPES ||
    // Some browsers report an empty/generic type for SVG.
    (["png", "jpg", "jpeg", "webp", "svg"].includes(ext) &&
      (!file.type || file.type === "application/octet-stream"));
  if (!typeOk) return "Logo must be a PNG, JPG, WebP or SVG image.";
  if (file.size > LOGO_MAX_BYTES) return "Logo must be 2 MB or smaller.";
  if (file.size === 0) return "That logo file is empty.";
  return "";
}

type StorageLike = {
  storage: {
    from: (bucket: string) => {
      upload: (
        path: string,
        file: File,
        options: { cacheControl: string; upsert: boolean; contentType: string }
      ) => Promise<{ error: { message: string } | null }>;
      getPublicUrl: (path: string) => { data: { publicUrl: string } };
    };
  };
};

/** Uploads the logo and returns its public URL, or a clear error message. */
export async function uploadOrgLogo(
  supabase: StorageLike,
  orgId: string,
  file: File
): Promise<{ url: string | null; error: string | null }> {
  const validationError = validateLogoFile(file);
  if (validationError) return { url: null, error: validationError };
  const ext =
    LOGO_TYPES[file.type] ??
    (file.name.split(".").pop()?.toLowerCase().replace("jpeg", "jpg") || "png");
  const safeName =
    file.name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^\.+/, "").slice(0, 80) ||
    `logo.${ext}`;
  const path = `${orgId}/${crypto.randomUUID()}-${safeName}`;
  const contentType =
    file.type && file.type in LOGO_TYPES
      ? file.type
      : ext === "svg"
        ? "image/svg+xml"
        : `image/${ext === "jpg" ? "jpeg" : ext}`;
  const { error } = await supabase.storage
    .from(LOGO_BUCKET)
    .upload(path, file, { cacheControl: "3600", upsert: false, contentType });
  if (error) {
    return {
      url: null,
      error:
        `Logo upload failed: ${error.message}. ` +
        "If this is the first logo upload, run supabase/migrations/0008 " +
        "(org-logos bucket + policies) in this database, then try again.",
    };
  }
  const { data } = supabase.storage.from(LOGO_BUCKET).getPublicUrl(path);
  return { url: data.publicUrl, error: null };
}
