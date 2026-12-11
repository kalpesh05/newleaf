import React, { forwardRef } from "react";
import ReactDOM from "react-dom";

interface CardProps {
  title: string;
}

export const Card: React.FC<CardProps> = ({ title, children }) => (
  <div>
    <h1>{title}</h1>
    {children}
  </div>
);

export const Input = forwardRef(({ label }, ref) => (
  <label>
    {label}
    <input ref={ref} />
  </label>
));

export function Badge({ text }) {
  return <span>{text}</span>;
}
Badge.defaultProps = { text: "New" };

ReactDOM.render(<Card title="Hi" />, document.getElementById("root"));
