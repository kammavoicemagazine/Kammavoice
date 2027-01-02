import { NextResponse } from "next/server";

export function GET(request: Request) {
  return NextResponse.redirect(new URL("/calendar/2027-calendar.pdf", request.url), 307);
}
