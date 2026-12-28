import type { Metadata } from "next";
import { seoMetadata } from "@/lib/seo";
import PublicShell from "../components/public/PublicShell";
import SellerLeadForm from "./SellerLeadForm";
import "./seller-lead.css";

export const metadata: Metadata = seoMetadata({title:"Free Cash Offer for Your Maryland House — 5-Step Seller Intake",description:"Tell iVIbeZ about your Maryland property in five short steps and receive a fair, confidential, no-obligation cash offer. Any condition, flexible closing.",path:"/seller-lead-sheet",keywords:["sell my house fast Maryland","iVIbeZ Solutions","Maryland services"]});

export default function Page() {
  return (<PublicShell><SellerLeadForm /></PublicShell>);
}
