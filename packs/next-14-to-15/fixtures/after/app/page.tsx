import { cookies, headers } from "next/headers";

export async function Page() {
  const cookieStore = await cookies();
  const headerList = await headers();
  return [cookieStore, headerList];
}
