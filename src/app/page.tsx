import { redirect } from "next/navigation";

// This app is only the admin panel; it lives at /admin.
export default function Page() {
  redirect("/admin");
}
