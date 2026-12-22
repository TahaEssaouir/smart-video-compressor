"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Check, ChevronDown, Copy, Gauge, Minus, Plus, Scale, Sparkles, Terminal } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type {
  AnalyzeResponse,
  AudioMode,
  Codec,
  CompressionPlan,
  CompressionSettings,
  EncoderMode,
  PixelFormatMode,
  ProfileId,
  QualityCheck,
  Speed,
} from "@/lib/api";

const PROFILE_ICONS: Record<ProfileId, typeof Sparkles> = { quality: Sparkles, balanced: Scale, maximum: Gauge };
const CODEC_LABEL: Record<Codec, string> = { hevc: "H.265", av1: "AV1", h264: "H.264" };
const CODEC_HINT: Record<Codec, string> = {
  hevc: "Codec principal · meilleur rapport qualité / taille",
  av1: "Option avancée · plus compact, encodage plus lent",
  h264: "Compatibilité · lisible partout, fichier plus lourd",
};
const SPEED_LABEL: Record<Speed, string> = { slow: "Lent", medium: "Moyen", fast: "Rapide" };

interface Option<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
  hint?: string;
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Option<T>[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex w-full rounded-lg border border-border bg-panel p-0.5">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={option.disabled}
            title={option.hint}
            onClick={() => onChange(option.value)}
            className={`relative flex-1 rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors disabled:opacity-40 ${
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {active && (
              <motion.span
                layoutId={`seg-${label}`}
                className="absolute inset-0 rounded-md border border-border bg-accent"
                transition={{ duration: 0.2, ease: [0.25, 1, 0.5, 1] }}
              />
            )}
            <span className="relative">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[13px] font-medium">{label}</span>
        {hint && <span className="text-right text-xs text-muted-foreground">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

interface SettingsPanelProps {
  analysis: AnalyzeResponse;
  settings: CompressionSettings;
  onChange: (patch: Partial<CompressionSettings>) => void;
  plan: CompressionPlan | null;
  planError: string | null;
  hardwareCodecs: Codec[];
  hardwareName: string | null;
}

export function SettingsPanel({ analysis, settings, onChange, plan, planError, hardwareCodecs, hardwareName }: SettingsPanelProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const profile = analysis.profiles.find((p) => p.id === settings.profile) ?? analysis.profiles[1];
  const codec = settings.codec ?? profile.codec;
  const speed = settings.speed ?? profile.speed;
  const crf = settings.crf ?? plan?.crf ?? profile.crf;
  const crfMax = codec === "av1" ? 63 : 51;
  const src = analysis.analysis;

  const selectProfile = (id: ProfileId) => onChange({ profile: id, codec: null, crf: null, speed: null });

  return (
    <div className="space-y-6">
      <div role="radiogroup" aria-label="Profil de compression" className="grid gap-3 md:grid-cols-3">
        {analysis.profiles.map((p) => {
          const Icon = PROFILE_ICONS[p.id];
          const active = p.id === settings.profile;
          const recommended = p.id === analysis.recommended_profile;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => selectProfile(p.id)}
              className={`group relative flex flex-col items-start rounded-2xl border p-4 text-left transition-[border-color,background-color] duration-200 ${
                active ? "border-signal/60 bg-signal/[0.05]" : "border-border bg-card hover:border-foreground/20"
              }`}
            >
              <div className="flex w-full items-center justify-between">
                <span
                  className={`flex size-8 items-center justify-center rounded-lg border transition-colors ${
                    active ? "border-signal/40 text-signal" : "border-border text-muted-foreground"
                  }`}
                >
                  <Icon className="size-4" strokeWidth={1.8} />
                </span>
                {recommended && (
                  <span className="rounded-full border border-signal/30 px-2 py-0.5 text-[10px] font-medium tracking-wide text-signal uppercase">
                    Recommandé
                  </span>
                )}
              </div>
              <span className="mt-4 font-semibold tracking-tight">{p.label}</span>
              <span className="mt-1 text-sm text-pretty text-muted-foreground">{p.description}</span>
              <span className="mt-4 font-mono text-[11px] text-muted-foreground tabular">
                {CODEC_LABEL[p.codec]} · CRF {p.crf} · {SPEED_LABEL[p.speed].toLowerCase()}
              </span>
            </button>
          );
        })}
      </div>

      <p className="text-sm text-muted-foreground">
        <span className="text-foreground">Pourquoi ce choix : </span>
        {analysis.recommendation_reason}
      </p>

      <div className="grid gap-5 rounded-2xl border border-border bg-card p-4 sm:p-5 md:grid-cols-2">
        <Field label="Codec" hint={CODEC_HINT[codec]}>
          <Segmented
            label="codec"
            value={codec}
            onChange={(value) => onChange({ codec: value === profile.codec ? null : value, crf: null })}
            options={(["hevc", "av1", "h264"] as Codec[]).map((c) => ({ value: c, label: CODEC_LABEL[c] }))}
          />
        </Field>
        <Field label="Vitesse d'encodage" hint="Plus lent = fichier plus compact à qualité égale">
          <Segmented
            label="vitesse"
            value={speed}
            onChange={(value) => onChange({ speed: value === profile.speed ? null : value })}
            options={(["slow", "medium", "fast"] as Speed[]).map((s) => ({ value: s, label: SPEED_LABEL[s] }))}
          />
        </Field>

        <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="md:col-span-2">
          <CollapsibleTrigger
            render={
              <button
                type="button"
                className="flex w-full items-center justify-between border-t border-hairline pt-4 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground"
              />
            }
          >
            Options avancées
            <ChevronDown className={`size-4 transition-transform duration-200 ${advancedOpen ? "rotate-180" : ""}`} />
          </CollapsibleTrigger>
          <CollapsibleContent className="grid gap-5 pt-5 md:grid-cols-2">
            <Field label="Encodeur" hint={hardwareName ? `Matériel : ${hardwareName}` : "Aucun encodeur matériel détecté"}>
              <Segmented<EncoderMode>
                label="encodeur"
                value={settings.encoder}
                onChange={(value) => onChange({ encoder: value, crf: null })}
                options={[
                  { value: "software", label: "Logiciel (qualité)" },
                  { value: "hardware", label: "Matériel (vitesse)", disabled: !hardwareCodecs.includes(codec) },
                ]}
              />
            </Field>
            <Field label={plan?.hardware ? "Qualité constante" : "CRF"} hint="Plus bas = meilleure qualité, fichier plus gros">
              <div className="flex items-center gap-2">
                <Button variant="outline" size="icon" aria-label="Diminuer" onClick={() => onChange({ crf: Math.max(crf - 1, 0) })}>
                  <Minus />
                </Button>
                <div className="flex h-8 min-w-16 flex-1 items-center justify-center rounded-lg border border-border bg-panel font-mono text-sm tabular">
                  {crf}
                  <span className="ml-1.5 text-xs text-muted-foreground">{settings.crf == null ? "auto" : "manuel"}</span>
                </div>
                <Button variant="outline" size="icon" aria-label="Augmenter" onClick={() => onChange({ crf: Math.min(crf + 1, crfMax) })}>
                  <Plus />
                </Button>
                <Button variant="ghost" size="sm" disabled={settings.crf == null} onClick={() => onChange({ crf: null })}>
                  Auto
                </Button>
              </div>
            </Field>
            <Field
              label="Format de pixel"
              hint={`Source : ${src.chroma_subsampling} ${src.bit_depth}-bit`}
            >
              <Segmented<PixelFormatMode>
                label="pixels"
                value={settings.pixel_format}
                onChange={(value) => onChange({ pixel_format: value })}
                options={[
                  { value: "preserve", label: "Préserver la source" },
                  { value: "compat", label: "Compatibilité 4:2:0" },
                ]}
              />
            </Field>
            <Field label="Audio" hint={src.audio.length ? `${src.audio.length} piste(s) · ${src.audio[0].codec}` : "Aucune piste"}>
              <Segmented<AudioMode>
                label="audio"
                value={settings.audio}
                onChange={(value) => onChange({ audio: value })}
                options={[
                  { value: "copy", label: "Copie sans perte" },
                  { value: "aac", label: "AAC haut débit" },
                ]}
              />
            </Field>
            <Field label="Vérification de qualité" hint="VMAF + SSIM contre l'original">
              <Segmented<QualityCheck>
                label="qualite"
                value={settings.quality_check}
                onChange={(value) => onChange({ quality_check: value })}
                options={[
                  { value: "sampled", label: "Échantillons" },
                  { value: "full", label: "Intégrale" },
                  { value: "off", label: "Aucune" },
                ]}
              />
            </Field>
          </CollapsibleContent>
        </Collapsible>
      </div>

      <PlanSummary plan={plan} error={planError} />
    </div>
  );
}

function PlanSummary({ plan, error }: { plan: CompressionPlan | null; error: string | null }) {
  const [showCommand, setShowCommand] = useState(false);
  if (error) {
    return (
      <div className="flex gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {error}
      </div>
    );
  }
  if (!plan) return <div className="h-28 animate-pulse rounded-2xl border border-border bg-panel" />;

  const command = plan.command.map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" ");

  return (
    <div className="rounded-2xl border border-border bg-panel p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[13px] font-medium">Plan d&apos;encodage</h3>
        <span className="font-mono text-xs text-muted-foreground tabular">
          {plan.encoder_label} · {plan.rate_control_label} · preset {plan.preset} · {plan.pix_fmt} · {plan.container.toUpperCase()}
        </span>
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
        {plan.preserves.map((item) => (
          <li key={item} className="flex items-center gap-1.5 text-sm">
            <Check className="size-3.5 text-success" /> {item}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm text-muted-foreground">{plan.audio_summary}</p>
      <AnimatePresence initial={false}>
        {plan.warnings.map((warning) => (
          <motion.p
            key={warning}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="mt-2 flex gap-2 overflow-hidden text-sm text-warning"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            {warning}
          </motion.p>
        ))}
      </AnimatePresence>
      <div className="mt-3 border-t border-hairline pt-3">
        <button
          type="button"
          onClick={() => setShowCommand((v) => !v)}
          className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <Terminal className="size-3.5" /> {showCommand ? "Masquer" : "Afficher"} la commande FFmpeg
        </button>
        {showCommand && (
          <div className="relative mt-2">
            <pre className="max-h-40 overflow-auto rounded-lg border border-hairline bg-background p-3 pr-10 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
              {command}
            </pre>
            <Button
              variant="ghost"
              size="icon-sm"
              className="absolute top-1.5 right-1.5"
              aria-label="Copier la commande"
              onClick={() => navigator.clipboard.writeText(command).then(() => toast.success("Commande copiée"))}
            >
              <Copy />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
