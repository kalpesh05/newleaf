export interface GreetingProps {
  name: string;
  count?: number;
}

export function Greeting({ name, count }: GreetingProps) {
  return <div>{name}: {count}</div>;
}
