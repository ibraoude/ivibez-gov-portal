import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";

export const metadata = pageMetadata("referral-terms");

export default function Page() {
  return <PublicPage data={PAGES["referral-terms"]} />;
}
