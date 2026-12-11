import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

export function Users() {
  const { data: users, isLoading } = useQuery({
    queryKey: ["/api/users"],
    queryFn: async () => (await fetch("/api/users")).json(),
  });

  if (isLoading) return <div>Loading...</div>;
  return <div>{users.length}</div>;
}
