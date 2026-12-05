"use client";

import { RecoverScreen } from "@/components/recover/recover-screen";

export default function Error({ error }: { error: unknown }) {
  return <RecoverScreen error={error} />;
}
