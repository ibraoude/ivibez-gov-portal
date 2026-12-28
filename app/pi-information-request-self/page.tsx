import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";

export const metadata = pageMetadata("pi-information-request-self");

export default function Page() {
  return <PublicPage data={PAGES["pi-information-request-self"]} />;
}
