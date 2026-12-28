import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";

export const metadata = pageMetadata("property-solutions");

export default function Page() {
  return <PublicPage data={PAGES["property-solutions"]} />;
}
