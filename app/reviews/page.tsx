import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";
import { ApprovedReviews } from "../components/public/ApprovedReviews";

export const metadata = pageMetadata("reviews");

export default function Page() {
  // ApprovedReviews renders only real reviews the client consented to
  // share and an admin approved — nothing until those exist.
  return (
    <PublicPage data={PAGES["reviews"]} afterHero={<ApprovedReviews />} />
  );
}
