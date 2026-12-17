import React from "react";
import { BrowserRouter, Route, Switch } from "react-router-dom";
import AiDatabaseCreator from "./pages/aiDatabaseCreator/index.js";

export default function App() {
  return (
    <BrowserRouter>
      <Switch>
        <Route path="/ai-database-creator" component={AiDatabaseCreator} />
      </Switch>
    </BrowserRouter>
  );
}
