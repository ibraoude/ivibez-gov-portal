import type { Metadata } from "next";
import PublicShell from "../components/public/PublicShell";
import SellerLeadForm from "./SellerLeadForm";
import "./seller-lead.css";

export const metadata: Metadata = {
  title: "Sell Your Property — Seller Lead Sheet",
  description: "Tell iVIbeZ Solutions about your property in five short steps and receive a fair, no-obligation offer. Any condition, flexible closing timeline.",
  alternates: { canonical: "/seller-lead-sheet" },
  openGraph: { title: "Sell Your Property | iVIbeZ Solutions LLC", description: "Confidential seller intake — fair, no-obligation offer in any condition.", url: "/seller-lead-sheet" },
};

export default function Page() {
  return (<PublicShell><SellerLeadForm /></PublicShell>);
}
