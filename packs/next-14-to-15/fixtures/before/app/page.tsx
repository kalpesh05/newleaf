import { cookies, headers } from "next/headers";

export async function Page() {
  const cookieStore = cookies();
  const headerList = headers();
  return [cookieStore, headerList];
}
