import { redirect } from "next/navigation";

// The calendar lives in 日程规划 (ADR 0031); the old 「日历」 placeholder is gone. Keeps old links working.
export default function Page() {
  redirect("/schedule");
}
