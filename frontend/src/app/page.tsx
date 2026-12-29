import { AccessGate } from "@/components/access-gate";
import { SiteHeader } from "@/components/site-header";
import { Workspace } from "@/components/workspace";

const FACTS = [
  { value: "40 Go +", label: "Import par fragments, reprise après coupure" },
  { value: "1:1", label: "Résolution, cadence, 10-bit, 4:2:2 et HDR conservés" },
  { value: "VMAF", label: "Qualité mesurée contre l'original, jamais supposée" },
];

const METHOD = [
  {
    title: "Analyse FFprobe",
    text: "Codec, débit, profondeur de couleur, sous-échantillonnage, HDR (HLG / PQ), pistes audio. Les sources Canon (XF-AVC, ALL-I 4:2:2 10-bit) sont reconnues.",
  },
  {
    title: "Réglages adaptés",
    text: "Le CRF est ajusté à la résolution et au débit de la source. Aucun redimensionnement, aucune baisse de cadence, aucune conversion chromatique implicite.",
  },
  {
    title: "Encodage x265",
    text: "HEVC logiciel par défaut pour la meilleure efficacité. AV1 (SVT) pour réduire encore, H.264 pour la compatibilité, matériel (QSV, NVENC, AMF) pour la vitesse.",
  },
  {
    title: "Contrôle du résultat",
    text: "Lecture, durée, résolution, cadence, couleur et audio sont vérifiés, puis VMAF et SSIM sont calculés. Des captures sans perte permettent la comparaison visuelle.",
  },
];

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main className="relative flex-1">
        <div className="grain-grid pointer-events-none absolute inset-x-0 top-0 h-[420px]" aria-hidden />
        <div className="relative mx-auto max-w-6xl px-4 sm:px-6">
          <section className="pt-14 pb-12 sm:pt-20">
            <p className="font-mono text-xs tracking-wide text-signal uppercase">Compression vidéo · Canon · HEVC / AV1</p>
            <h1 className="mt-4 max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
              Vos rushes de podcast, bien plus légers. La qualité, vérifiée.
            </h1>
            <p className="mt-4 max-w-2xl text-pretty text-muted-foreground sm:text-lg">
              Importez une ou plusieurs vidéos de 40 Go, choisissez un profil, récupérez un fichier compressé dont la qualité est mesurée objectivement face à l&apos;original.
            </p>
            <dl className="mt-10 grid gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-3">
              {FACTS.map((fact) => (
                <div key={fact.value} className="bg-panel px-5 py-4">
                  <dt className="font-mono text-xl font-medium">{fact.value}</dt>
                  <dd className="mt-1 text-sm text-muted-foreground">{fact.label}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section id="atelier" className="scroll-mt-20 pb-20">
            <AccessGate>
              <Workspace />
            </AccessGate>
          </section>

          <section id="methode" className="scroll-mt-20 border-t border-hairline py-16">
            <h2 className="text-2xl font-semibold tracking-tight">Méthode</h2>
            <p className="mt-2 max-w-2xl text-muted-foreground">
              Un réglage par défaut prudent, des choix expliqués, et une vérification systématique : la réduction de taille ne doit rien coûter de visible.
            </p>
            <ol className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {METHOD.map((item, index) => (
                <li key={item.title} className="border-t border-border pt-4">
                  <span className="font-mono text-xs text-signal">{String(index + 1).padStart(2, "0")}</span>
                  <h3 className="mt-2 font-medium">{item.title}</h3>
                  <p className="mt-2 text-sm text-pretty text-muted-foreground">{item.text}</p>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </main>
      <footer className="border-t border-hairline">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-6 text-xs text-muted-foreground sm:flex-row sm:justify-between sm:px-6">
          <span>Smart Video Compressor — traitement sur le serveur de compression, sans compte ni base de données.</span>
          <span>Fichiers temporaires supprimés automatiquement après téléchargement ou expiration.</span>
        </div>
      </footer>
    </>
  );
}
