export function Card({ className = "", ...props }: React.ComponentProps<"div">) {
  return <div className={`flex flex-col p-4 rounded-lg ${className}`.trim()} {...props} />;
}
