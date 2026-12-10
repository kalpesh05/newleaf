import { useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  const api = import.meta.env.VITE_API_URL;
  return <button onClick={() => setCount(count + 1)}>{api}: {count}</button>;
}
