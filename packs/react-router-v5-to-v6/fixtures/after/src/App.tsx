import { Routes, Route, Navigate, useNavigate } from "react-router-dom";

function Home() {
  const navigate = useNavigate();
  return <button onClick={() => navigate("/about")}>About</button>;
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Navigate to="/" replace />
    </Routes>
  );
}
