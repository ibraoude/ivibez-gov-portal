import type { ReactNode } from "react";
import PublicHeader from "./PublicHeader";
import PublicFooter from "./PublicFooter";
import "./public-site.css";
export default function PublicShell({ children }: { children: ReactNode }) {
  return (<div className="ivibez-public flex min-h-screen flex-col"><PublicHeader /><main className="flex-1">{children}</main><PublicFooter /></div>);
}
export const btnPrimary="btn btn-primary";
export const btnGhost="btn btn-outline-white";
export const btnDark="btn btn-secondary";
export const eyebrow="section-label";
export const heroSection="gov-hero";
export const wrap="container";
export const sectionHeading="section-title";
export const sectionSub="section-subtitle";
