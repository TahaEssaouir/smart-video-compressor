"use client";

import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { KeyRound, Loader2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ApiError, UNAUTHORIZED_EVENT, UNLOCKED_EVENT, api, getAccessCode, setAccessCode } from "@/lib/api";

type GateState = "checking" | "locked" | "offline" | "open";

const EASE = [0.25, 1, 0.5, 1] as const;

async function verify(): Promise<GateState> {
  try {
    const health = await api.health();
    if (!health.access_code_required) return "open";
    if (!getAccessCode()) return "locked";
    await api.system();
    return "open";
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      setAccessCode(null);
      return "locked";
    }
    return "offline";
  }
}

export function AccessGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<GateState>("checking");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const check = useCallback(() => verify().then(setState), []);

  useEffect(() => {
    check();
    const lock = () => {
      if (getAccessCode()) setError("Le code d'accès n'est plus valide.");
      setAccessCode(null);
      setState("locked");
    };
    window.addEventListener(UNAUTHORIZED_EVENT, lock);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, lock);
  }, [check]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = code.trim();
    if (!value) return;
    setSubmitting(true);
    setError(null);
    setAccessCode(value);
    try {
      await api.system();
      setCode("");
      setState("open");
      window.dispatchEvent(new Event(UNLOCKED_EVENT));
    } catch (err) {
      setAccessCode(null);
      setError(err instanceof ApiError && err.status === 401 ? "Code incorrect." : err instanceof Error ? err.message : "Vérification impossible.");
    } finally {
      setSubmitting(false);
    }
  };

  if (state === "open") return <>{children}</>;

  return (
    <AnimatePresence mode="wait">
      <motion.div
        key={state}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: EASE }}
        className="mx-auto max-w-md rounded-2xl border border-border bg-panel p-6 sm:p-8"
      >
        {state === "checking" && (
          <div className="flex items-center gap-3 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Connexion au serveur de compression…
          </div>
        )}

        {state === "offline" && (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold tracking-tight">Serveur injoignable</h2>
            <p className="text-sm text-pretty text-muted-foreground">
              Le serveur de compression est peut-être en veille ou en cours de démarrage. Le réveil prend en général une à deux minutes.
            </p>
            <Button
              variant="outline"
              onClick={() => {
                setState("checking");
                check();
              }}
            >
              <RefreshCw data-icon="inline-start" />
              Réessayer
            </Button>
          </div>
        )}

        {state === "locked" && (
          <form onSubmit={submit} className="space-y-4">
            <div className="flex items-center gap-3">
              <span className="flex size-9 items-center justify-center rounded-full border border-signal/40 text-signal">
                <KeyRound className="size-4" />
              </span>
              <h2 className="text-lg font-semibold tracking-tight">Accès protégé</h2>
            </div>
            <p className="text-sm text-pretty text-muted-foreground">
              Ce serveur de compression est privé. Saisissez le code d&apos;accès pour importer et compresser des vidéos.
            </p>
            <label className="block space-y-2">
              <span className="text-sm font-medium">Code d&apos;accès</span>
              <input
                type="password"
                autoComplete="current-password"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                aria-invalid={error ? true : undefined}
                className="h-11 w-full rounded-lg border border-border bg-background px-3 font-mono text-sm outline-none transition-colors focus-visible:border-signal/60 focus-visible:ring-2 focus-visible:ring-signal/30 aria-invalid:border-destructive/60"
              />
            </label>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button type="submit" size="lg" disabled={submitting || !code.trim()} className="h-11 w-full font-semibold">
              {submitting && <Loader2 className="animate-spin" data-icon="inline-start" />}
              Déverrouiller
            </Button>
          </form>
        )}
      </motion.div>
    </AnimatePresence>
  );
}
