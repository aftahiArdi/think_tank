"use client";

import { RecoverScreen } from "@/components/recover/recover-screen";

// Covers failures in the root layout itself, so it brings its own document.
export default function GlobalError({ error }: { error: unknown }) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>
        <RecoverScreen error={error} />
      </body>
    </html>
  );
}
