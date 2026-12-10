"use client";

import { useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  const api = process.env.NEXT_PUBLIC_API_URL;
  return <button onClick={() => setCount(count + 1)}>{api}: {count}</button>;
}
