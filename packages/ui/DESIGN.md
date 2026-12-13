# App shell redesign — brand spec

Mirrors `infinitumcorporation.ai`: the same palette, the same Helvetica stack, the same
11–13 px uppercase meta labels, square controls and hairline rules, at the site's display
scale. `.fig` frames live in the Figma file; this file is the written contract the CSS and
the tests are held to.

## Tokens (all five, unchanged — the site uses exactly these)

| Token | Value | Use |
| --- | --- | --- |
| `--paper` | `#ffffff` | page and controls |
| `--ink` | `#111820` | text, the emphasis rule, primary button |
| `--muted` | `#52606b` | secondary text, resting nav and labels |
| `--line` | `#d6dce1` | hairlines, input borders, card edges |
| `--accent` | `#111820` | focus ring, hover only (ink; no colour accents) |

`--bar-blur` is `rgba(255,255,255,.96)` (no new hex).

## Type

System Helvetica stack, headings weight 400.

| Role | Size | Tracking | Line height |
| --- | --- | --- | --- |
| `h1` | `clamp(38px, 6vw, 76px)` | `-.065em` | `.98` |
| `h2` | `clamp(24px, 3vw, 38px)` | `-.045em` | `1.05` |
| lead paragraph | `clamp(17px, 1.5vw, 20px)` | `-.01em` | `1.45` |
| body | `16px` | — | `1.55` |
| label / meta | `11px` | `.12em`, uppercase | — |
| small / nav | `13px` | — | — |

## Structure

- Bar: 72 px (64 px ≤ 720 px), sticky, `backdrop-filter: blur(12px)` over the
  translucent paper, one hairline below.
- Nav: 13 px muted links; the current one is inked and carries a 2 px rule that wipes in
  from the left (`scaleX(0) → 1`).
- Page head: title and action share a baseline; the head sits on an **ink** rule.
- Sections: `clamp(48px, 6vw, 110px)` apart, `--line` rules, an uppercase eyebrow above.
- Controls: 46 px (44 px ≤ 720 px), square, ink border; primary inverts to paper on ink.
- Focus: 2 px accent at 5 px offset, everywhere.

## Non-negotiables (enforced by `src/app-shell.test.ts`)

1. Exactly the five hexes above; no sixth.
2. No gradients, `box-shadow`, `text-shadow` or `drop-shadow`.
3. Headings weight 400; the system Helvetica stack; no `@font-face` or `@import`.
4. The `™` mark keeps the live site's size and position.
5. Every vendored copy stays byte-identical to the canonical file.
