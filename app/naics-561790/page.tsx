import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";

export const metadata = pageMetadata("naics-561790");

export default function Page() {
  return <PublicPage data={PAGES["naics-561790"]} />;
}
