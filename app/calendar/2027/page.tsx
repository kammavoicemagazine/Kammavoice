import type { Metadata } from "next";
import Calendar2027Client from "@/components/calendar/Calendar2027Client";

const canonicalUrl = "https://kammavoice.com/calendar/2027";
const shareDescription = "Explore the official Kamma Voice 2027 digital calendar. Turn through all 12 months and enjoy the calendar online for free.";

export const metadata: Metadata = {
  title: "Kamma Voice 2027 Desk Calendar",
  description: shareDescription,
  manifest: "/calendar/2027.webmanifest",
  alternates: { canonical: canonicalUrl },
  icons: {
    icon: "/calendar/2027-icon-512.png",
    apple: "/calendar/2027-icon-512.png",
  },
  openGraph: {
    title: "Kamma Voice 2027 Digital Calendar",
    description: shareDescription,
    url: canonicalUrl,
    type: "website",
    images: [{ url: "https://kammavoice.com/calendar/2027-social.jpg", width: 1200, height: 630, alt: "Kamma Voice 2027 calendar, featuring original January calendar artwork." }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Kamma Voice 2027 Digital Calendar",
    description: shareDescription,
    images: ["https://kammavoice.com/calendar/2027-social.jpg"],
  },
};

export default function Calendar2027Page() {
  return <Calendar2027Client />;
}
