"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { setOptions, importLibrary } from "@googlemaps/js-api-loader";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { getRecaptchaToken } from "@/lib/security/recaptcha-client";
import { safeRelativePath } from "@/lib/security/safe-redirect";
import { createClient } from "@/lib/supabase/client";
import { Eye, EyeOff } from "lucide-react";
import Link from "next/link";
import ThemeToggle from "@/components/ThemeToggle";

const US_STATES = [
"AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA","HI","ID","IL","IN","IA","KS",
"KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY",
"NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY"
];

function isValidUSZip(zip: string) {
return /^\d{5}(-\d{4})?$/.test(zip.trim());
}

type FormData = {
first_name: string;
last_name: string;
phone: string;
email: string;
password: string;
confirm_password: string;
address_line1: string;
address_line2: string;
city: string;
state: string;
postal_code: string;
country: string;
country_code: string;
};

type InputProps = {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  error?: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  autocomplete?: string;
  full?: boolean;
  required?: boolean;
};

type PasswordInputProps = {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  visible: boolean;
  toggle: () => void;
  error?: string;
};

type Errors = Partial<Record<keyof FormData, string>>;

export default function Signup() {

const router = useRouter();
const searchParams = useSearchParams();
const supabase = createClient();

// Invitation flow: an invited user arrives as /signup?inviteToken=...
// The token must survive signup, email verification, and login, or the
// invitation stays pending and they land in a portal with no record.
const inviteToken = searchParams.get("inviteToken")?.trim() || null;
const explicitReturnTo = safeRelativePath(searchParams.get("returnTo"));
const inviteAcceptPath = inviteToken
  ? `/invite/accept?token=${encodeURIComponent(inviteToken)}`
  : null;
// Verification email lands back on the accept page (via returnTo),
// unless the caller explicitly asked for a different returnTo.
const effectiveReturnTo = explicitReturnTo || inviteAcceptPath || undefined;
const loginHref = inviteToken
  ? `/login?inviteToken=${encodeURIComponent(inviteToken)}`
  : "/login";

// Account type: an explicit ?account_type=client|contractor wins, then
// the returnTo portal (/client… vs /contractor… or /vendor…), then
// client — the public signup links (request service, quote, services)
// are client-facing, and contractors can switch with one tap below.
// The choice is sent as account_type; /api/signup forwards only
// "client" into auth metadata. A staff role can never be chosen here.
type AccountType = "client" | "contractor";
const queryAccountType = (
  searchParams.get("account_type") ??
  searchParams.get("accountType") ??
  searchParams.get("type") ??
  ""
).trim().toLowerCase();
const defaultAccountType: AccountType =
  queryAccountType === "client" ? "client"
  : queryAccountType === "contractor" || queryAccountType === "vendor"
    ? "contractor"
  : explicitReturnTo?.startsWith("/contractor") ||
      explicitReturnTo?.startsWith("/vendor")
    ? "contractor"
    : "client";

// Backup copy of the token: if the verification/login round-trip drops
// the query string, LoginForm can still recover it from localStorage.
useEffect(() => {
  if (!inviteToken) return;
  try {
    window.localStorage.setItem("ivibez_invite_token", inviteToken);
  } catch { /* storage unavailable (private mode etc.) — query string still carries it */ }
}, [inviteToken]);

const address1Ref = useRef<HTMLInputElement | null>(null);

const [loading,setLoading] = useState(false);
const [errors,setErrors] = useState<Errors>({});
const [formError,setFormError] = useState("");
const [notice,setNotice] = useState("");

const [accountType,setAccountType] = useState<AccountType>(defaultAccountType);
const [showPassword,setShowPassword] = useState(false);
const [showConfirmPassword,setShowConfirmPassword] = useState(false);

const [formData,setFormData] = useState<FormData>({
first_name:"",
last_name:"",
phone:"",
email:"",
password:"",
confirm_password:"",
address_line1:"",
address_line2:"",
city:"",
state:"",
postal_code:"",
country:"United States",
country_code:"US"
});

useEffect(()=>{

// Manual typing must always work. Google Places is only an enhancement:
// if the key is missing, blocked by referrer restrictions on the deployed
// domain, or fails to load, the field stays a plain text input and the
// typed value is never reset.
const input = address1Ref.current;
if(!(input instanceof HTMLInputElement)) return;

// Sync every native input event (typing, paste, browser autofill, and any
// value Google writes directly to the DOM) into React state, so the
// controlled input can never revert to a stale value.
const syncTypedValue = () => {
  const typed = input.value;
  setFormData(prev => prev.address_line1 === typed ? prev : { ...prev, address_line1: typed });
};
input.addEventListener("input", syncTypedValue);

const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
if(!key) return () => input.removeEventListener("input", syncTypedValue);

let cancelled = false;
let autocomplete: any = null;

// Google calls window.gm_authFailure when the key is rejected (e.g.
// referrer not allowed on this domain). Tear the widget down, remove its
// dropdown/error icon, and leave manual entry untouched.
const previousAuthFailure = (window as any).gm_authFailure;
(window as any).gm_authFailure = () => {
  try { autocomplete?.unbindAll?.(); } catch { /* already gone */ }
  document.querySelectorAll(".pac-container").forEach(el => el.remove());
  input.removeAttribute("style");
  input.disabled = false;
  input.readOnly = false;
  syncTypedValue();
  if (typeof previousAuthFailure === "function") previousAuthFailure();
};

(async()=>{
try {
setOptions({ key, v:"weekly" });
const lib = await importLibrary("places");
if (cancelled) return;

autocomplete = new (lib as any).Autocomplete(input,{
fields:["address_components"],
types:["address"]
});

autocomplete.addListener("place_changed",()=>{

const place = autocomplete.getPlace();
const comps = place?.address_components || [];

// No usable place (manual entry / Enter without selecting): keep exactly
// what the user typed, never blank the field.
if (!comps.length) { syncTypedValue(); return; }

const get = (type:string)=>
comps.find((c:any)=>c.types.includes(type))?.long_name || "";

const getShort = (type:string)=>
comps.find((c:any)=>c.types.includes(type))?.short_name || "";

const street = `${get("street_number")} ${get("route")}`.trim();

setFormData(prev=>({
...prev,
address_line1: street || input.value || prev.address_line1,
city:get("locality") || get("postal_town") || prev.city,
state:getShort("administrative_area_level_1") || prev.state,
postal_code:get("postal_code") || prev.postal_code,
country:get("country") || prev.country || "United States",
country_code:getShort("country") || prev.country_code || "US"
}));

});
} catch {
// Maps failed to load (blocked key, network, referrer): manual entry only.
document.querySelectorAll(".pac-container").forEach(el => el.remove());
input.removeAttribute("style");
input.disabled = false;
input.readOnly = false;
}
})();

return () => {
  cancelled = true;
  input.removeEventListener("input", syncTypedValue);
  try { autocomplete?.unbindAll?.(); } catch { /* ignore */ }
  (window as any).gm_authFailure = previousAuthFailure;
};

},[]);

const validate = () => {

const e:Errors = {};

if(!formData.first_name) e.first_name="First name required";
if(!formData.last_name) e.last_name="Last name required";
if(!formData.email) e.email="Email required";

if(!formData.password || formData.password.length < 10)
e.password="Password must be at least 10 characters";

if(formData.password !== formData.confirm_password)
e.confirm_password="Passwords do not match";

if(!formData.address_line1) e.address_line1="Address required";
if(!formData.city) e.city="City required";
if(!formData.state) e.state="State required";

if(!isValidUSZip(formData.postal_code))
e.postal_code="Valid ZIP required";

const parsed = parsePhoneNumberFromString(formData.phone,"US");
if(!parsed || !parsed.isValid())
e.phone="Valid phone required";

setErrors(e);

const firstInvalid = Object.keys(e)[0];
if (firstInvalid) document.getElementById(firstInvalid)?.focus();

return Object.keys(e).length === 0;

};

const handleSignup = async () => {

if(!validate()) return;

setLoading(true);
setFormError("");
setNotice("");
setErrors({});

try{

// A stale local session must never block a new signup.
await supabase.auth.signOut({scope:"local"}).catch(()=>{});

let recaptchaToken = "";
try {
  recaptchaToken = await getRecaptchaToken("signup");
} catch (captchaErr) {
  console.error("reCAPTCHA failed", captchaErr);
  setFormError("Security verification could not load on this site. Refresh the page and try again. If it keeps happening, the site reCAPTCHA key/domain needs to be fixed (NEXT_PUBLIC_RECAPTCHA_SITE_KEY in Vercel and this domain added in Google reCAPTCHA).");
  return;
}

if (inviteToken) {
  try {
    window.localStorage.setItem("ivibez_invite_token", inviteToken);
  } catch { /* ignore — returnTo below is the primary carrier */ }
}

const res = await fetch("/api/signup",{
method:"POST",
headers:{ "Content-Type":"application/json" },
body:JSON.stringify({ recaptchaToken,...formData, account_type: accountType, returnTo: effectiveReturnTo })
});

const data = await res.json().catch(()=>({}));

if(!res.ok){
const field = typeof data?.field === "string" ? data.field : "";
const message = data?.error || `Signup failed (server returned ${res.status}). Please try again.`;
if (field && field in formData) {
  setErrors({[field]: message} as Errors);
  document.getElementById(field)?.focus();
} else {
  setFormError(message);
}
return;
}

// M3: the account is unconfirmed until the emailed verification link
// is clicked; Supabase blocks sign-in until then, so do not attempt
// an immediate login — tell the user to verify first.
if(data?.verification_required){
const baseNotice = data?.message || "Account created. Check your email and click the verification link to confirm your address before signing in.";
setNotice(inviteToken
  ? `${baseNotice} Your invitation will be completed after you verify your email and log in — use the same email address the invitation was sent to.`
  : `${baseNotice} You will land in your ${accountType === "client" ? "client" : "contractor"} portal.`);
return;
}

const { data:loginData, error:loginError } =
await supabase.auth.signInWithPassword({
email:formData.email.toLowerCase(),
password:formData.password
});

if(loginError || !loginData?.session){

// Keep the invitation attached to the login step instead of dropping it.
if (inviteToken) {
  router.push(`/login?inviteToken=${encodeURIComponent(inviteToken)}`);
  return;
}
router.push(explicitReturnTo || "/login");
return;

}

// Signed in right away: finish accepting the invitation first, so the
// profile/org/role (and contractor/client record) are set up before
// landing in a portal.
if (inviteAcceptPath) {
  router.push(inviteAcceptPath);
  return;
}
router.push(explicitReturnTo || (accountType === "client" ? "/client" : "/contractor"));

}
catch(err){
console.error("Signup request failed", err);
setFormError("Could not reach the signup server. Check your connection, refresh, and try again.");
}
finally{
setLoading(false);
}

};

return (

<div className="min-h-screen bg-gray-50 flex flex-col text-gray-900 dark:bg-[#0b1220] dark:text-[#e6edf7]">
<a href="#main-content" className="skip-link">Skip to main content</a>
<header className="flex w-full items-center justify-end px-4 pt-4 sm:px-6">
<ThemeToggle />
</header>
<main id="main-content" tabIndex={-1} className="mx-auto flex w-full max-w-4xl flex-1 items-center px-4 py-6 sm:px-6">
<div className="w-full bg-white shadow-xl rounded-2xl p-6 sm:p-10 dark:bg-[#111c30]">
<div className="flex justify-center mb-4">
{/* Big iVibeZ Solutions logo only (mini wordmark image removed) */}
<Link href="/" aria-label="iVIbeZ Solutions — Back to website" className="flex flex-wrap items-baseline justify-center">
<span className="text-4xl font-black text-green-700 tracking-tight dark:text-green-400">iVibeZ</span>
<span className="ml-2 text-xl font-bold text-emerald-700 tracking-tight dark:text-emerald-300">Solutions</span>
</Link>
</div>

<h1 className="text-3xl font-bold text-center mb-2">
Create Your Account
</h1>
<p className="text-center text-sm text-gray-600 mb-8">Fields marked <span aria-hidden="true">*</span> are required.</p>
{inviteToken && (
<p role="status" className="mb-6 rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm font-medium text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
You are creating an account to accept an invitation. Use the same email address the invitation was sent to, then verify your email and log in — your invitation will be completed automatically.
</p>
)}

{notice && (<div role="status" className="mb-6 rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm font-medium text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">{notice} <Link href={loginHref} className="font-semibold underline">Go to login</Link></div>)}
{formError && (<div role="alert" className="mb-6 rounded-xl border border-red-300 bg-red-50 p-4 text-sm font-medium text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">{formError}</div>)}
<form
onSubmit={(e)=>{
e.preventDefault();
handleSignup();
}}
className="grid md:grid-cols-2 gap-6"
>

<fieldset className="md:col-span-2">
<legend className="mb-2 text-sm font-medium">
I am signing up as <span aria-hidden="true">*</span><span className="sr-only">(required)</span>
</legend>
<div className="grid gap-3 sm:grid-cols-2">
{([
  { value: "client", title: "Client",
    detail: "Request service and track quotes, contracts, invoices and documents. No organization needed." },
  { value: "contractor", title: "Contractor",
    detail: "Work with iVIbeZ: assignments, documents, compliance and payouts." },
] as const).map((option) => (
  <label key={option.value}
    className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border p-4 transition ${
      accountType === option.value
        ? "border-green-700 bg-emerald-50 dark:border-green-500 dark:bg-emerald-950"
        : "border-gray-300 hover:border-gray-400 dark:border-slate-600"}`}>
    <input
      type="radio"
      name="account_type"
      value={option.value}
      checked={accountType === option.value}
      onChange={() => setAccountType(option.value)}
      className="mt-1 h-4 w-4 shrink-0 accent-green-700"
    />
    <span>
      <span className="block font-semibold">{option.title}</span>
      <span className="block text-sm text-gray-600 dark:text-slate-300">{option.detail}</span>
    </span>
  </label>
))}
</div>
{inviteToken && (
<p className="mt-2 text-sm text-gray-600 dark:text-slate-300">
Your invitation sets your final access when you accept it, whichever option you pick here.
</p>
)}
</fieldset>

<Input
label="First Name"
name="first_name"
required
value={formData.first_name}
onChange={(v)=>setFormData({...formData,first_name:v})}
error={errors.first_name}
autocomplete="given-name"
/>

<Input
label="Last Name"
name="last_name"
required
value={formData.last_name}
onChange={(v)=>setFormData({...formData,last_name:v})}
error={errors.last_name}
autocomplete="family-name"
/>

<Input
label="Phone"
name="phone"
type="tel"
required
value={formData.phone}
onChange={(v)=>setFormData({...formData,phone:v})}
error={errors.phone}
autocomplete="tel"
/>

<Input
label="Email"
name="email"
required
type="email"
value={formData.email}
onChange={(v)=>setFormData({...formData,email:v})}
error={errors.email}
autocomplete="email"
/>

<PasswordInput
label="Password"
name="password"
value={formData.password}
onChange={(v)=>setFormData({...formData,password:v})}
visible={showPassword}
toggle={()=>setShowPassword(!showPassword)}
error={errors.password}
/>

<PasswordInput
label="Confirm Password"
name="confirm_password"
value={formData.confirm_password}
onChange={(v)=>setFormData({...formData,confirm_password:v})}
visible={showConfirmPassword}
toggle={()=>setShowConfirmPassword(!showConfirmPassword)}
error={errors.confirm_password}
/>

<Input
label="Address Line 1"
name="address_line1"
required
value={formData.address_line1}
onChange={(v)=>setFormData(prev=>({...prev,address_line1:v}))}
error={errors.address_line1}
inputRef={address1Ref}
full
autocomplete="address-line1"
/>

<Input
label="Address Line 2"
name="address_line2"
value={formData.address_line2}
onChange={(v)=>setFormData({...formData,address_line2:v})}
autocomplete="address-line2"
full
/>

<Input
label="City"
name="city"
required
value={formData.city}
onChange={(v)=>setFormData({...formData,city:v})}
error={errors.city}
autocomplete="address-level2"
/>

<div>

<label htmlFor="state" className="block text-sm font-medium mb-1">
State <span aria-hidden="true">*</span><span className="sr-only">(required)</span>
</label>

<select
id="state"
name="state"
required
autoComplete="address-level1"
aria-invalid={errors.state ? true : undefined}
aria-describedby={errors.state ? "state-error" : undefined}
value={formData.state}
onChange={(e)=>setFormData({...formData,state:e.target.value})}
className="input-large"
>

<option value="">Select state</option>

{US_STATES.map(s=>(
<option key={s} value={s}>
{s}
</option>
))}

</select>

{errors.state && (
<p id="state-error" className="text-red-700 text-sm" role="alert">
{errors.state}
</p>
)}

</div>

<Input
label="ZIP Code"
name="postal_code"
required
value={formData.postal_code}
onChange={(v)=>setFormData({...formData,postal_code:v})}
error={errors.postal_code}
autocomplete="postal-code"
/>

<button
type="submit"
disabled={loading}
aria-busy={loading}
className="md:col-span-2 w-full py-4 bg-green-700 hover:bg-green-800 text-white font-semibold rounded-xl"
>

{loading ? "Creating Account…" : "Create Account"}

</button>

</form>

<p className="text-center text-sm text-gray-600 mt-6">
Already have an account?{" "}
<Link href={loginHref} className="text-emerald-700 font-semibold hover:underline">
Log in
</Link>
</p>

<p className="text-center text-sm text-gray-600 mt-3">
Need help? Call <a href="tel:+13024687119" className="font-semibold text-emerald-700 underline">302-468-7119</a>{" "}
or email <a href="mailto:Contact@ivibezsolutions.com" className="font-semibold text-emerald-700 underline">Contact@ivibezsolutions.com</a>
</p>

</div>
</main>
</div>

);

}

function Input({
  label,
  name,
  value,
  onChange,
  type = "text",
  error,
  inputRef,
  autocomplete,
  full,
  required,
}: InputProps) {

  return (
    <div className={full ? "md:col-span-2" : ""}>

      <label htmlFor={name} className="block text-sm font-medium mb-1">
        {label} {required && <><span aria-hidden="true">*</span><span className="sr-only">(required)</span></>}
      </label>

      <input
        id={name}
        name={name}
        ref={inputRef}
        type={type}
        required={required}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autocomplete}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${name}-error` : undefined}
        className="input-large"
      />

      {error && (
        <p id={`${name}-error`} className="text-red-700 text-sm" role="alert">
          {error}
        </p>
      )}

    </div>
  );
}

function PasswordInput({
  label,
  name,
  value,
  onChange,
  visible,
  toggle,
  error,
}: PasswordInputProps) {

  return (
    <div className="relative">

      <label htmlFor={name} className="block text-sm font-medium mb-1">
        {label} <span aria-hidden="true">*</span><span className="sr-only">(required)</span>
      </label>

      <input
        id={name}
        name={name}
        type={visible ? "text" : "password"}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="new-password"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${name}-error` : name === "password" ? "password-hint" : undefined}
        className="input-large pr-14"
      />

      <button
        type="button"
        onClick={toggle}
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        className="absolute right-1 top-6 flex h-11 w-11 items-center justify-center text-gray-600"
      >
        {visible ? <EyeOff size={20} aria-hidden /> : <Eye size={20} aria-hidden />}
      </button>

      {name === "password" && !error && (
        <p id="password-hint" className="text-sm text-gray-600">Use at least 10 characters.</p>
      )}
      {error && (
        <p id={`${name}-error`} className="text-red-700 text-sm" role="alert">
          {error}
        </p>
      )}

    </div>
  );
}