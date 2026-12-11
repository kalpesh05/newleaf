import { createRoot } from "react-dom/client";
import React, { forwardRef } from "react";
import ReactDOM from "react-dom";

interface CardProps {
  children?: React.ReactNode;
  title: string;
}

export const Card: React.FC<CardProps> = ({ title, children }) => (
  <div>
    <h1>{title}</h1>
    {children}
  </div>
);

export const Input = ({ label, ref }) => (
  <label>
    {label}
    <input ref={ref} />
  </label>
);

export function Badge({ text = "New" }) {
  return <span>{text}</span>;
}

createRoot(document.getElementById("root")).render(<Card title="Hi" />);
