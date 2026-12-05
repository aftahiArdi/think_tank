import { PasswordGate } from "@/components/auth/password-gate";
import { googleConfigured } from "@/lib/google-auth";
import { Aurora } from "@/components/ui/aurora";

// Read at request time: the Google keys aren't present when the image is built.
export const dynamic = "force-dynamic";

export default function LoginPage() {
  return (
    <div className="relative min-h-screen" style={{ backgroundColor: "var(--background)" }}>
      <Aurora
        colorStops={["#3b82f6", "#8b5cf6", "#ec4899"]}
        speed={0.4}
        amplitude={0.5}
      />
      <div className="relative z-10">
        <PasswordGate google={googleConfigured()} />
      </div>
    </div>
  );
}
