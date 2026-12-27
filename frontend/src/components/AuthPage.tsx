import { useState, type FormEvent } from "react";
import { AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { ApiError } from "../lib/api";
import type { FieldError } from "../types/api";

type AuthMode = "login" | "register";

export default function AuthPage() {
  const { login, register } = useAuth();

  const [mode, setMode] = useState<AuthMode>("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldError[]>([]);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setErrorMessage(null);
    setFieldErrors([]);
  };

  const getFieldError = (field: string) =>
    fieldErrors.find((err) => err.field === field)?.message;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setFieldErrors([]);

    const trimmedEmail = email.trim();
    const trimmedName = name.trim();

    if (!trimmedEmail) {
      setFieldErrors([{ field: "email", message: "Email is required" }]);
      return;
    }

    if (mode === "register" && password.length < 8) {
      setFieldErrors([
        {
          field: "password",
          message: "Password must be at least 8 characters",
        },
      ]);
      return;
    }

    if (mode === "login" && password.length === 0) {
      setFieldErrors([{ field: "password", message: "Password is required" }]);
      return;
    }

    setIsSubmitting(true);

    try {
      if (mode === "login") {
        await login(trimmedEmail, password);
      } else {
        await register({
          email: trimmedEmail,
          password,
          ...(trimmedName ? { name: trimmedName } : {}),
        });
      }
    } catch (error) {
      if (error instanceof ApiError) {
        setErrorMessage(error.message);
        setFieldErrors(error.errors ?? []);
      } else {
        setErrorMessage("Unable to reach the TaskForge API. Is the server running?");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-6 sm:p-8 shadow-2xl space-y-6">
        {/* Header */}
        <div className="text-center space-y-2">
          <div className="mx-auto h-11 w-11 rounded-xl bg-indigo-500 text-white flex items-center justify-center font-bold text-base shadow-lg shadow-indigo-500/20">
            TF
          </div>
          <h1 className="text-xl font-semibold tracking-tight">
            {mode === "login" ? "Sign in to TaskForge" : "Create your TaskForge account"}
          </h1>
          <p className="text-xs text-slate-400">
            Manage background jobs, retries, schedules, and queue health
          </p>
        </div>

        {/* Mode Switch */}
        <div className="grid grid-cols-2 rounded-xl border border-slate-800 bg-slate-950 p-1 text-xs">
          <button
            type="button"
            onClick={() => switchMode("login")}
            className={`py-2 rounded-lg font-medium transition ${
              mode === "login"
                ? "bg-indigo-500 text-white shadow"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Login
          </button>
          <button
            type="button"
            onClick={() => switchMode("register")}
            className={`py-2 rounded-lg font-medium transition ${
              mode === "register"
                ? "bg-indigo-500 text-white shadow"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Register
          </button>
        </div>

        {/* Error Alert */}
        {errorMessage && (
          <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4 text-xs" noValidate>
          {mode === "register" && (
            <div className="space-y-1.5">
              <label htmlFor="auth-name" className="block font-medium text-slate-300">
                Name <span className="text-slate-500">(optional)</span>
              </label>
              <input
                id="auth-name"
                type="text"
                autoComplete="name"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Akshay Patel"
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
              />
              {getFieldError("name") && (
                <p className="text-rose-400">{getFieldError("name")}</p>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="auth-email" className="block font-medium text-slate-300">
              Email
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
            />
            {getFieldError("email") && (
              <p className="text-rose-400">{getFieldError("email")}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="auth-password" className="block font-medium text-slate-300">
              Password
            </label>
            <div className="relative">
              <input
                id="auth-password"
                type={showPassword ? "text" : "password"}
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === "register" ? "Minimum 8 characters" : "Enter password"}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 pr-10 text-sm text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute inset-y-0 right-2.5 flex items-center text-slate-400 hover:text-slate-200"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {getFieldError("password") && (
              <p className="text-rose-400">{getFieldError("password")}</p>
            )}
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full rounded-xl bg-indigo-500 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-400 disabled:opacity-60 disabled:cursor-not-allowed transition flex items-center justify-center gap-2"
          >
            {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {mode === "login" ? "Sign In" : "Create Account"}
          </button>
        </form>
      </div>
    </div>
  );
}
