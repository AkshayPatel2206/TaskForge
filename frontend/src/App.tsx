import AuthPage from "./components/AuthPage";
import Dashboard from "./components/Dashboard";
import { useAuth } from "./context/AuthContext";

export default function App() {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-300 text-sm">
        Restoring TaskForge session...
      </div>
    );
  }

  if (!user) {
    return <AuthPage />;
  }

  return <Dashboard />;
}
