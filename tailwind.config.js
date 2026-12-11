/**
 * ARC design tokens — the Conformed Set (docs/project-status.md §3).
 *
 * "ARC is a working drawing set — the day is drafted, not listed." Adopted
 * 2026-08-08, superseding Porcelain Ledger; full spec and the RN port guide are
 * in docs/design-research/implementation/, and the ADR is in docs/decisions.md.
 *
 * The load-bearing idea is the SURFACE SYSTEM, not the palette: every content
 * block is a drafting device whose container encodes what it holds — ruled
 * plate (records), measured field (verdicts), margin annotation
 * (prose), ruled grid (metrics), recessed stock (inputs), stamped plate (the
 * one next action). See src/components/ui/block.tsx. A block gets exactly one
 * device, and devices never nest.
 *
 * Light mode IS the identity — there are deliberately no dark: variants in the
 * app (see the ADR in docs/decisions.md). Mirror any palette change into
 * src/constants/theme.ts, which exists for APIs that need literal colours.
 *
 * @type {import('tailwindcss').Config}
 */
module.exports = {
  content: ['./app/**/*.{js,jsx,ts,tsx}', './src/**/*.{js,jsx,ts,tsx}'],
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: {
        // The sheet, its plates, and its recesses. Bone-neutral drafting stock.
        //   DEFAULT = the page · hi = plates/cards · dim = input wells · deep = recessed edges
        //
        // NOT A CLASS, but part of the ground and easy to lose: the PAPER GRID
        // — a 9pt drafting rule at 6% ink printed on `paper` itself, drawn once
        // by the exported `PaperGrid` in src/components/ui/screen.tsx from a
        // repeat-tiled PNG — rendered by `Screen` and by the six roots that
        // bypass it (Coach, the three pickers, app lock, error boundary). It has no
        // token here because nothing styles it with `className`; it is tuned in
        // `paperGrid` (src/constants/theme.ts) and specified in
        // 00-design-spec.md §4a. Mentioned here so a future palette change to
        // `paper` remembers the grid sits on top of it. (Distinct from the
        // mockup's `--desk` grid, which is presentation chrome and does not
        // ship — conflating the two is exactly how the grid got dropped once.)
        paper: { DEFAULT: '#E7E4DA', hi: '#F5F3EC', dim: '#D9D5C8', deep: '#C6C1B0' },
        // Alias of paper.hi. SHIM — ZERO CONSUMERS as of 2026-08-09 (swept over
        // all 191 source files in app/ + src/, class and palette.* mirror
        // alike). It used to say "kept so existing bg-porcelain usages don't
        // break"; there are no such usages, the Conformed Set sweep took them
        // all. Kept because a dead token is one line and deleting it can break
        // an unmerged branch — not because anything depends on it. Use
        // `bg-paper-hi`.
        porcelain: '#F5F3EC',
        // The rule. One weight does almost all the work.
        //
        // CONTRAST, and it is the one thing in this palette that does NOT clear
        // its threshold: WCAG 1.4.11 asks 3:1 of non-text visuals, and DEFAULT
        // measures paper-hi 2.29:1 · paper 2.00:1 · paper-dim 1.73 · paper-deep
        // 1.41. ACCEPTED for plate borders, row separators and the margin rule
        // (they enclose text that is itself >=5.97:1, so nothing needed to read
        // a value or identify a control depends on seeing them), OPEN for the
        // `well` device, whose border marks an input. Decision recorded in
        // docs/project-status.md §3 and the ADR. If it is ever darkened, the
        // measured landing point is #7E7767 (4.01 on paper-hi / 3.50 on paper)
        // at the same 1px weight — and it must move in src/constants/theme.ts
        // in the same change.
        //
        // `soft` and `strong` are SHIMS. As classes both have ZERO CONSUMERS as
        // of 2026-08-09 — but note palette.hairlineStrong (theme.ts) is LIVE in
        // app/settings.tsx, so `strong` cannot be retired from the pair
        // without editing that screen. `strong` is byte-identical to DEFAULT
        // anyway: it could not render differently even if it were used.
        hairline: { DEFAULT: '#A9A28E', soft: '#C6C1B0', strong: '#A9A28E' },
        // Warm-neutral ink, three voices. `muted` is the metadata layer, so it
        // must clear 4.5:1 on every surface it sits on. Measured, all four:
        // paper 5.97:1 ✓ · paper-hi 6.84:1 ✓ · paper-dim 5.17:1 ✓ ·
        // paper-deep 4.21:1 ✗ — muted FAILS on paper-deep. No screen puts it
        // there today (the one paper-deep chip, mode-control.tsx, carries
        // ink-secondary at 5.83:1), and none should: on paper-deep the
        // metadata voice is `ink-secondary`, not `ink-muted`.
        ink: { DEFAULT: '#1C1911', secondary: '#443F30', muted: '#5C5340' },
        // The one accent (petrol). Budget is a CEILING, not a quota: the Home
        // hero, ONE primary action per screen, completion stamps, the user's own
        // chat bubbles, the active tab, the Coach presence dot. Nothing else.
        // Settings carries no accent at all.
        //
        // Live as of 2026-08-09: DEFAULT, `deep` (5 class uses), `on` (33 class
        // + 21 palette.pineOn). ZERO CONSUMERS: `bright`, `soft`, `tint`.
        // `soft` is the first candidate for retirement — #E7EEE6 is a leftover
        // GREEN tint from the pre-petrol pine (green-dominant, G238 > B230),
        // while petrol is blue-dominant (B78 > G69), so it no longer harmonises
        // with the accent it is named after. `tint` at least leans blue.
        // Retiring any of them means editing src/constants/theme.ts in the same
        // change (the standing mirror rule).
        pine: {
          DEFAULT: '#12454E',
          deep: '#082A30',
          bright: '#4E96A1',
          on: '#F5F3EC',
          soft: '#E7EEE6',
          tint: '#9FBEC2',
        },
        // Biological state ONLY — pillars, freshness, biomarkers, overdue
        // screenings. Never interface chrome; the accent never marks biology.
        // This firewall was a finding in all six hostile reviews.
        //
        // THREE VALUES PER STATE, and they are not interchangeable
        // (00-design-spec.md §2):
        //   DEFAULT — the SWATCH. Fills and icons only, where 3:1 applies.
        //   ink     — the TEXT cut, darkened until it clears 4.5:1.
        //   bar     — the GAUGE cut (FB3). One consumer, described below.
        //
        // The swatches are not text colours and never were: as text on paper-hi
        // they measure optimal 3.82 · good 5.13 · caution 3.41 · poor 5.44 —
        // two of the four fail outright and the pair that passes only does so
        // by luck of hue. The ink cuts clear 4.5:1 on paper (6.46 / 6.14 /
        // 5.91 / 6.11), on paper-hi (7.40 / 7.04 / 6.77 / 7.00) and on
        // paper-dim (5.60 / 5.32 / 5.12 / 5.29). On paper-deep only `optimal`
        // clears (4.56); good 4.34, caution 4.17 and poor 4.31 fall short, so
        // signal TEXT does not belong on paper-deep. No screen puts it there.
        //
        // THE `bar` CUT (FB3, 2026-09-21) — added for ONE consumer, the Eat
        // tab's macro bars (`MacroBar`, app/nutrition.tsx), after the owner
        // judged FB2's ink-cut fills on the device: *"the colors should pop a
        // little more."* FB2 filled the bars with the `ink` cut because the
        // SWATCH is under the non-text floor on the `paper-deep` rail (optimal
        // 2.36, caution 2.10); that was legible and drab — the ink cuts are the
        // TEXT cuts, darkened for reading, not for colour.
        //
        // Each `bar` value is the MOST CHROMATIC colour that exists at that
        // state's own hue while still clearing 4.5:1 against the rail. Derived,
        // not picked: hue held to within 0.9° of the swatch in OKLCh, integer
        // sRGB searched for maximum chroma subject to the floor. Chroma against
        // the ink cut: optimal +17%, good +23%, caution +7%, poor +35%. On the
        // rail 4.59 / 4.59 / 4.56 / 4.56; on `paper`, which is what the grid
        // device actually sits on, 6.50 / 6.50 / 6.46 / 6.46.
        //
        // **There is no more pop available here.** Raising chroma further means
        // lightening, and lightening drops the fill under the floor — so these
        // four are the ceiling, and `caution` is the hue the floor costs most:
        // at 4.5:1 on a light warm stock a yellow IS a brown, which is why its
        // gain is 7% where poor's is 35%. Anything more colourful than this
        // needs a different rail, not a different cut.
        //
        // `unknown` is the metadata ink itself — an absent reading is absent,
        // not a state — so it needs neither a text cut nor a bar cut, and it is
        // deliberately left at 4.21:1 on the rail, BELOW all four graded cuts:
        // a withheld verdict must never out-shout a stated one.
        //
        // THE `wrap` CUT (round 4, E2) — the same bars' overage. Past target
        // the excess wraps back over the bar from the left in a DARKER SHADE of
        // the bar's own colour: each `bar` value at half its sRGB channels, so
        // the hue is the state's and the layer reads as "more of it". 1.80–1.88:1
        // against the bar cut it lies on (geometry and the printed `+340` carry
        // the reading; the shade separates the layers), ~11.7:1 on `paper`.
        // `unknown` gets one too, so a withheld verdict can still show an
        // overage's length in its own neutral.
        signal: {
          optimal: { DEFAULT: '#2E8B57', ink: '#185A36', bar: '#005B30', wrap: '#002E18' },
          good: { DEFAULT: '#2C6C95', ink: '#24567A', bar: '#00537E', wrap: '#002A3F' },
          caution: { DEFAULT: '#A97B22', ink: '#6E4F15', bar: '#694900', wrap: '#352500' },
          poor: { DEFAULT: '#AA402C', ink: '#8F3524', bar: '#9D1700', wrap: '#4F0C00' },
          unknown: { DEFAULT: '#5C5340', wrap: '#2E2A20' },
        },
      },
      fontFamily: {
        // Three voices: label speaks in caps, serif speaks in prose, mono
        // measures. "Serif speaks, mono measures" — a standalone measurement in
        // the serif or label face is a bug.
        //
        // Deliberately plain CSS stacks, NOT nativewind/theme's platformSelect:
        // its custom-function syntax cannot carry a family name containing
        // spaces ("Iowan Old Style" compiled to an EMPTY declaration — verified
        // in the bundle registry). A quoted stack parses cleanly; native picks
        // the first family it has.
        //
        // These are iOS-NATIVE families. The browser mockup used Windows stacks
        // (Bahnschrift / Constantia) that do not exist on iOS — do not copy
        // those here. Confirm all three on a real device.
        label: ['Avenir Next Condensed', 'Helvetica Neue', 'system-ui', 'sans-serif'],
        serif: ['Iowan Old Style', 'Palatino', 'Georgia', 'serif'],
        mono: ['Menlo', 'Courier New', 'monospace'],
      },
      borderRadius: {
        // Square is the point: this is a drawing, not a bubble. `card` is kept
        // at 0 rather than deleted — but as a SHIM with ZERO CONSUMERS as of
        // 2026-08-09, not because anything still uses it. The old comment here
        // ("so any surviving `rounded-card` usage flattens automatically")
        // implied survivors; the sweep left none.
        card: '0px',
        btn: '2px',
      },
    },
  },
  plugins: [],
};
