import {
  BarChart3,
  Building2,
  FileText,
  LockKeyhole,
  Recycle,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { SERVICES } from "./content";

const ICONS: LucideIcon[] = [
  Sparkles, // Janitorial
  Building2, // Facility support
  FileText, // Paper & supplies
  LockKeyhole, // Secure data destruction
  Recycle, // Waste collection support
  BarChart3, // Professional & data
];

export default function ServiceCards() {
  return (
    <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {SERVICES.map((service, index) => {
        const Icon = ICONS[index] ?? Building2;
        return (
          <article
            key={service.title}
            className="rounded-[14px] border border-[#dbe5ec] bg-white p-6 shadow-[0_4px_18px_rgba(10,35,66,0.05)] dark:border-white/10 dark:bg-white/5"
          >
            <div className="mb-3.5 grid h-12 w-12 place-items-center rounded-xl bg-[#e3f4f5] text-[#0e7c86] dark:bg-[#0e7c86]/20 dark:text-[#7fe3ea]">
              <Icon className="h-6 w-6" aria-hidden />
            </div>
            <div className="text-[0.8rem] font-extrabold uppercase tracking-wide text-[#0e7c86] dark:text-[#7fe3ea]">
              {service.naics}
            </div>
            <h3 className="mb-2 mt-1 text-lg font-bold text-[#0a2342] dark:text-white">
              {service.title}
            </h3>
            <p className="text-[#5b6b7a] dark:text-gray-400">
              {service.description}
            </p>
          </article>
        );
      })}
    </div>
  );
}
