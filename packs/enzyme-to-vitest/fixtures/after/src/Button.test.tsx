import { vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";

test("clicks button", () => {
  const onClick = vi.fn();
  const wrapper = render(<button onClick={onClick}>Go</button>);
  fireEvent.click(wrapper);
  expect(onClick).toHaveBeenCalled();
});
