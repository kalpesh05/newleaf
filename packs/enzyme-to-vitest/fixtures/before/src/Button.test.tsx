import { shallow } from "enzyme";

test("clicks button", () => {
  const onClick = jest.fn();
  const wrapper = shallow(<button onClick={onClick}>Go</button>);
  wrapper.simulate("click");
  expect(onClick).toHaveBeenCalled();
});
