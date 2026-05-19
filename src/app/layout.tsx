import type { Metadata } from "next";
import "./styles.css";

export const metadata: Metadata = {
  title: "Signal",
  description: "Opportunity intelligence for career investigation."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

