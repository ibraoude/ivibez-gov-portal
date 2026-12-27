import type { ReactNode } from "react";
import { CAGE, EMAIL, LOCATION, PHONE_DISPLAY, UEI } from "./content";

type Row = { label: string; value: ReactNode };

/** Navy registration/snapshot panel used on the public pages. */
export default function CompanyPanel({
  title,
  rows,
  children,
}: {
  title: string;
  rows: Row[];
  children?: ReactNode;
}) {
  return (
    <aside className="rounded-[14px] bg-[#0a2342] p-7 text-white">
      <h3 className="mb-4 text-lg font-bold">{title}</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2">
        {rows.map((row) => (
          <div key={row.label} className="contents">
            <dt className="font-semibold text-[#9fc3dd]">{row.label}</dt>
            <dd className="break-words font-bold">{row.value}</dd>
          </div>
        ))}
      </dl>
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
    <ul className="my-5 space-y-1">
      {items.map((item, index) => (
        <li
          key={index}
          className="relative py-1.5 pl-8 text-[#33475b] before:absolute before:left-0 before:font-black before:text-[#0e7c86] before:content-['✓'] dark:text-gray-300 dark:before:text-[#7fe3ea]"
        >
          {item}
        </li>
      ))}
    </ul>
  );
}
