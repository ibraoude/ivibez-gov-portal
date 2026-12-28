import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";

export const metadata = pageMetadata("naics-562119");

export default function Page() {
  return <PublicPage data={PAGES["naics-562119"]} />;
}
