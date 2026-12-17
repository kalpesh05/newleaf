import React from "react";

export class DeleteAccount extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: false, password: "" };
  }

  submit() {
    if (this.state.password === "") {
      this.setState({ error: "Password Required", lastAttempted: true });
    }
  }

  render() {
    return <div>{this.state.error}</div>;
  }
}
