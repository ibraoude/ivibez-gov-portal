import type { ReactNode } from "react";
import { CAGE, EMAIL, LOCATION, PHONE_DISPLAY, UEI } from "./content";

type Row = { label: string; value: ReactNode };

/** Navy registration/snapshot panel used on the public pages. */
export default function CompanyPanel({
  title,
  rows,
  children,
  headingLevel = 2,
}: {
  title: string;
  rows: Row[];
  children?: ReactNode;
  /** IV-20: match the surrounding outline (h2 under page h1, h3 under a section h2). */
  headingLevel?: 2 | 3;
}) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return (
    <aside className="bg-[#0A1F44] p-8 text-white">
      <Heading className="mb-2 text-lg font-bold">{title}</Heading>
      <table className="reg-table" style={{ marginBottom: 0 }}><caption className="sr-only">{title}</caption>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <th scope="row">{row.label}</th>
              <td className="break-words">{row.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {children}
    </aside>
  );
}

export const registrationRows: Row[] = [
  { label: "Legal name", value: "iVIbeZ Solutions LLC" },
  { label: "SAM.gov", value: "Registered" },
  { label: "UEI", value: UEI },
  { label: "CAGE", value: CAGE },
  { label: "Location", value: LOCATION },
  { label: "Phone", value: PHONE_DISPLAY },
  { label: "Email", value: EMAIL },
];

export function CheckList({ items }: { items: ReactNode[] }) {
  return (
    <ul className="green-check-list">
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}
