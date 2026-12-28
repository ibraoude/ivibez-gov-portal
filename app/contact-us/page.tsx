import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";

export const metadata = pageMetadata("contact-us");

export default function Page() {
  return <PublicPage data={PAGES["contact-us"]} />;
}
