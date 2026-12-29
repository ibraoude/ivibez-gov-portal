import Link from "next/link";
import PublicPage, { pageMetadata } from "../components/public/PublicPage";
import { PAGES } from "../components/public/pages-data";

export const metadata = pageMetadata("seller");

export default function Page() {
  return (
    <PublicPage
      data={PAGES["seller"]}
      afterHero={
        <>
        <section className="section">
          <div className="container">
            <h2 className="section-title">Sell Your Home Quickly and Effortlessly with Cash Offers (Hassle-Free)!</h2>
            <p className="section-subtitle">
              Welcome to a simpler way of navigating real estate. Whether
              you&apos;re looking to sell your home quickly, find a property
              for your clients, or explore profitable investment
              opportunities, we are here to make it seamless and stress-free.
              Our tailored approach ensures that every client — whether a
              homeowner, realtor, or investor — receives the personalized
              attention and expert guidance they deserve. With us, selling
              your home or securing your next investment is easier, faster,
              and more reliable than ever. Let&apos;s help you achieve your
              real estate goals today.
            </p>
            <blockquote className="prop-quote">
              “Looking for new ways to make extra cash? Refer a seller and
              receive $500 when the deal is closed.”{" "}
              <Link href="/referral-form">Refer someone today →</Link>{" "}(<Link href="/referral-terms">referral terms</Link>)
            </blockquote>
          </div>
        </section>
        <section aria-labelledby="seller-evaluation-cta" className="bg-white py-10">
          <div className="container">
            <div className="rounded-2xl border-2 border-emerald-600 bg-[#0a1f44] px-6 py-8 text-center shadow-lg sm:px-10">
              <h2
                id="seller-evaluation-cta"
                className="text-2xl font-bold tracking-tight text-white sm:text-3xl"
              >
                Find out what your property could sell for
              </h2>
              <p className="mx-auto mt-3 max-w-2xl text-base text-slate-200">
                Tell us about the property in five short steps and receive a
                fair, no-obligation cash offer — any condition, flexible
                closing timeline, no repairs or cleaning needed.
              </p>
              <Link
                href="/seller-lead-sheet"
                className="btn btn-primary mt-6 inline-block px-8 py-4 text-lg font-bold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
              >
                Get My Free Property Evaluation
              </Link>
              <p className="mt-3 text-sm text-slate-300">
                Free and confidential. No obligation to accept.
              </p>
            </div>
          </div>
        </section>
        </>
      }
    />
  );
}
