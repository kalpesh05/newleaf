import { Switch, Route, Redirect, useHistory } from "react-router-dom";

function Home() {
  const history = useHistory();
  return <button onClick={() => history.push("/about")}>About</button>;
}

export function App() {
  return (
    <Switch>
      <Route exact path="/" component={Home} />
      <Redirect to="/" />
    </Switch>
  );
}
