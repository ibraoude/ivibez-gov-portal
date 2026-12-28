import type { Metadata } from "next";
import { seoMetadata } from "@/lib/seo";
export const metadata: Metadata = seoMetadata({title:"Apply as a Contractor or Vendor",description:"Apply to join the iVIbeZ Solutions contractor network for facility, janitorial, property, and government work across Maryland, DC, and Virginia.",path:"/contractor-apply",keywords:["contractor application Maryland","vendor application","iVIbeZ contractors"]});
export default function Layout({children}:{children:React.ReactNode}){return children}
