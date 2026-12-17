import React from "react";

export class CardUpdateForm extends React.Component {
  submit() {
    return {
      countryCode: userCurrency.toLowerCase() === "inr" ? "IN" : "US",
      currency: userCurrency.toLowerCase(),
    };
  }

  render() {
    return <div>Card Update</div>;
  }
}
