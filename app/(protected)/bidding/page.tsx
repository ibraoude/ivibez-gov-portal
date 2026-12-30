// Staff bidding UI lives at /bid-opportunities (0037 links /bidding/{id}).
import { redirect } from "next/navigation";

export default function BiddingIndexRedirect() {
  redirect("/bid-opportunities");
}
