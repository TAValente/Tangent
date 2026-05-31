import type { Metadata } from "next";
import "./styles.css";

export const metadata: Metadata = {
  title: "Tangent",
  description: "Opportunity discovery and preference learning."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
