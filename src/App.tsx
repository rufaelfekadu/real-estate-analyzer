import { useCallback, useEffect, useState } from "react";
import RealEstateAnalyzer from "./components/RealEstateAnalyzer";
import Login from "./components/Login";

type AuthState = "loading" | "anon" | "user";

export default function App() {
  const [auth, setAuth] = useState<AuthState>("loading");

  const refreshSession = useCallback(async () => {
    const r = await fetch("/api/auth/me", { credentials: "include" });
    if (r.ok) {
      setAuth("user");
      return;
    }
    setAuth("anon");
  }, []);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
    setAuth("anon");
  }

  if (auth === "loading") {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-8">
        <p className="text-slate-500">Loading…</p>
      </div>
    );
  }

  if (auth === "anon") {
    return <Login onLoggedIn={() => setAuth("user")} />;
  }

  return (
    <RealEstateAnalyzer onLogout={handleLogout} onUnauthorized={() => setAuth("anon")} />
  );
}
