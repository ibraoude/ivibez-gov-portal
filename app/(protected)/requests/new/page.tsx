import { redirect } from "next/navigation";
// New Request lives on the public side only.
export default function NewRequestPage() { redirect("/request-service"); }
