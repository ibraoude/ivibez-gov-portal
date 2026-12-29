// Display names: always the person's actual name — first + last, else
// full_name, else contact/company name — and only fall back to the full
// email address when no name is on file. Never derive a "name" from the
// email prefix (iedou@… is not a name).

export type NameLike = {
  first_name?: string | null;
  last_name?: string | null;
  full_name?: string | null;
  contact_name?: string | null;
  company_name?: string | null;
  email?: string | null;
} | null | undefined;

const clean = (v: string | null | undefined) => (v ?? "").trim();

/** "iedou" stored as full_name for iedou@… is an email prefix, not a name. */
function realFullName(person: NonNullable<NameLike>): string {
  const full = clean(person.full_name);
  if (!full) return "";
  const prefix = clean(person.email).split("@")[0].toLowerCase();
  if (prefix && full.toLowerCase() === prefix) return "";
  return full;
}

/** Actual full name if known; otherwise the full email, else fallback. */
export function displayName(person: NameLike, fallback = ""): string {
  if (!person) return fallback;
  const firstLast = [clean(person.first_name), clean(person.last_name)]
    .filter(Boolean)
    .join(" ");
  return (
    firstLast ||
    realFullName(person) ||
    clean(person.contact_name) ||
    clean(person.company_name) ||
    clean(person.email) ||
    fallback
  );
}

/** True when a real name (not just an email) is on file. */
export function hasRealName(person: NameLike): boolean {
  if (!person) return false;
  return Boolean(
    clean(person.first_name) ||
      clean(person.last_name) ||
      realFullName(person) ||
      clean(person.contact_name) ||
      clean(person.company_name)
  );
}

/** First name for greetings; fallback (e.g. "there") if no real name. */
export function greetingFirstName(person: NameLike, fallback = "there"): string {
  if (!person) return fallback;
  const first =
    clean(person.first_name) ||
    realFullName(person).split(/\s+/)[0] ||
    clean(person.contact_name).split(/\s+/)[0];
  return first || fallback;
}
