/**
 * Session 0 home page: proves the tokens, fonts and layout at 375 px and 1440 px.
 * The real landing page (screens/landing-*.png) is built in spec 07.
 */
export default function Home() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-landing flex-col px-6 py-12 md:px-12">
      <header className="flex items-center gap-3">
        <span aria-hidden className="size-4 rounded-pill bg-accent" />
        <span className="font-display text-title font-semibold tracking-display text-ink">
          Inkwise
        </span>
      </header>

      <section
        className="flex flex-1 flex-col justify-center gap-6 py-16"
        aria-labelledby="hero-title"
      >
        <p className="text-ui-s font-semibold uppercase tracking-overline text-accent">
          A writing copilot
        </p>
        <h1
          id="hero-title"
          className="max-w-section font-display text-display-xl font-semibold leading-display tracking-display text-ink"
        >
          Own your ink. <span className="text-accent">Skip the slop.</span>
        </h1>
        {/* 68ch: README "The draft is the hero" (layout measure, not a visual token). */}
        <p className="max-w-[68ch] font-reading text-ui-l leading-reading text-body">
          Inkwise helps you write clear, correct English anyone can follow — without
          handing your words to generic AI. It teaches you the rules as you draft,
          learns how you think and write, and shifts from coach to quiet editor as
          your craft grows.
        </p>
        <p className="text-ui text-soft">
          Opening for Kiroween 2026 in December.
        </p>
      </section>

      <footer className="border-t border-line pt-6 text-ui-s text-muted">
        Your writing is never used for training and is encrypted at rest.
      </footer>
    </main>
  );
}
