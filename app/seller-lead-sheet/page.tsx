import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";

export const metadata = pageMetadata("seller-lead-sheet");

export default function Page() {
  return <PublicPage data={PAGES["seller-lead-sheet"]} />;
}
