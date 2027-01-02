"use client";

import dynamic from "next/dynamic";

const Calendar2027Viewer = dynamic(() => import("./Calendar2027Viewer"), {
  ssr: false,
  loading: () => <div role="main" className="grid min-h-[100svh] place-items-center bg-slate-50 text-sm text-slate-600">Preparing your calendar…</div>,
});

export default function Calendar2027Client() {
  return <Calendar2027Viewer />;
}
