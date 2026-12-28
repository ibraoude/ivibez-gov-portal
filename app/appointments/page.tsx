import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";

export const metadata = pageMetadata("appointments");

export default function Page() {
  return <PublicPage data={PAGES["appointments"]} />;
}
