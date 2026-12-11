import PropTypes from "prop-types";

export function Greeting({ name, count }) {
  return <div>{name}: {count}</div>;
}

Greeting.propTypes = {
  name: PropTypes.string.isRequired,
  count: PropTypes.number,
};
