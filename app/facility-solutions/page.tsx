import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";

export const metadata = pageMetadata("facility-solutions");

export default function Page() {
  return <PublicPage data={PAGES["facility-solutions"]} />;
}
