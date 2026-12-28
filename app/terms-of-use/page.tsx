import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";

export const metadata = pageMetadata("terms-of-use");

export default function Page() {
  return <PublicPage data={PAGES["terms-of-use"]} />;
}
