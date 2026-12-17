import React from "react";
import { toast } from "react-toastify";
const crypt = require("../../src/helpers/crypt");
import { emailsToExludes } from "../../src/const";

export class InjectedCheckoutForm extends React.Component {
  constructor(props) {
    super(props);
    this.state = { payment: "idle" };
  }

  handlePay() {
    const token = crypt.decrypt("tok");
    this.props.stripe.createToken({ token, exclude: emailsToExludes }).then(() => {
      toast.error("Error Payment", {
        position: "bottom-left",
        autoClose: true,
        closeButton: false,
      });
    });
  }

  render() {
    return <button onClick={() => this.handlePay()}>Pay</button>;
  }
}
