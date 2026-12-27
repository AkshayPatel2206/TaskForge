import AuthPage from "./components/AuthPage";
import { useAuth } from "./context/AuthContext";

export default function App() {
  const { user, isLoading, logout } = useAuth();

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

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6">
      <div className="max-w-4xl mx-auto rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold">TaskForge Console</h1>
            <p className="text-xs text-slate-400">
              Signed in as {user.name ? `${user.name} (${user.email})` : user.email}
            </p>
          </div>
          <button
            onClick={logout}
            className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs hover:bg-slate-800"
          >
            Sign Out
          </button>
        </div>
        <p className="text-sm text-slate-400">
          Authentication complete. Ready to build the Dashboard &amp; Jobs Table in Step 4.
        </p>
      </div>
    </div>
  );
}
