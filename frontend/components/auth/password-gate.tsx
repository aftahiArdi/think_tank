"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Fingerprint } from "lucide-react";
import {
  isBiometricAvailable,
  isBiometricEnabled,
  registerBiometric,
  setCurrentUsername,
} from "@/lib/biometric";
import { restoreSession, saveDeviceToken } from "@/lib/device-token";

export function PasswordGate() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showBiometricSetup, setShowBiometricSetup] = useState(false);
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const router = useRouter();
  // If this device was signed in before, sign back in silently instead of
  // showing the form (iOS can drop a home-screen app's cookies).
  const [restoring, setRestoring] = useState(true);

  useEffect(() => {
    isBiometricAvailable().then(setBiometricAvailable);
    let cancelled = false;
    restoreSession().then((user) => {
      if (cancelled) return;
      if (user) {
        setCurrentUsername(user);
        router.replace("/");
        router.refresh();
      } else {
        setRestoring(false);
      }
    });
    return () => { cancelled = true; };
  }, [router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");

    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: username.trim().toLowerCase(), password }),
    });

    if (res.ok) {
      saveDeviceToken((await res.json().catch(() => ({}))).device);
      setCurrentUsername(username.trim().toLowerCase());
      if (biometricAvailable && !isBiometricEnabled()) {
        setShowBiometricSetup(true);
        setLoading(false);
        return;
      }
      router.push("/");
      router.refresh();
    } else {
      setError(
        res.status === 429
          ? "Too many attempts. Try again in a few minutes."
          : "Invalid username or password",
      );
      setPassword("");
    }
    setLoading(false);
  };

  const handleEnableBiometric = async () => {
    const ok = await registerBiometric();
    if (!ok) {
      setError("Face ID setup failed. You can enable it later in settings.");
    }
    router.push("/");
    router.refresh();
  };

  const handleSkipBiometric = () => {
    router.push("/");
    router.refresh();
  };

  if (restoring) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>Signing you back in…</p>
      </div>
    );
  }

  if (showBiometricSetup) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="w-full max-w-xs space-y-6 text-center">
          <div
            className="w-20 h-20 rounded-2xl flex items-center justify-center mx-auto"
            style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
          >
            <Fingerprint size={40} style={{ color: "var(--primary)" }} />
          </div>
          <div>
            <h2 className="text-xl font-bold" style={{ color: "var(--foreground)" }}>
              Enable Face ID?
            </h2>
            <p className="text-sm mt-2" style={{ color: "var(--muted-foreground)" }}>
              Unlock Think Tank with Face ID instead of typing your password every time.
            </p>
          </div>
          {error && <p className="text-red-500 text-sm">{error}</p>}
          <div className="space-y-2">
            <Button onClick={handleEnableBiometric} className="w-full">
              Enable Face ID
            </Button>
            <Button
              onClick={handleSkipBiometric}
              variant="ghost"
              className="w-full"
              style={{ color: "var(--muted-foreground)" }}
            >
              Skip for now
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <form onSubmit={handleSubmit} className="w-full max-w-xs space-y-4">
        <h1
          className="text-2xl font-bold text-center"
          style={{ color: "var(--foreground)" }}
        >
          think tank
        </h1>
        <Input
          type="text"
          placeholder="Username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoFocus
          autoComplete="username"
          autoCapitalize="none"
          className="text-center"
        />
        <Input
          type="password"
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          className="text-center"
        />
        {error && (
          <p className="text-red-500 text-sm text-center">{error}</p>
        )}
        <Button
          type="submit"
          className="w-full"
          disabled={loading || !username || !password}
        >
          {loading ? "..." : "Sign in"}
        </Button>
      </form>
    </div>
  );
}
