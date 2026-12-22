---
name: Knee-CPM Monitor
description: Clinical Lab Hybrid system pairing calm editorial daylight surfaces with a high-contrast dark oscilloscope telemetry workbench.
colors:
  primary: "#0d7480"
  primary-hover: "#0a5f69"
  primary-ink: "#ffffff"
  dark-accent: "#2ec4b6"
  dark-accent-bright: "#64e3d6"
  dark-accent-ink: "#0b1114"
  clinical-paper: "#f7f9fa"
  slate-surface: "#ecf0f2"
  elevated-white: "#ffffff"
  graphite-ink: "#1f3038"
  secondary-slate: "#3a4c55"
  muted-slate: "#5d6b72"
  workbench-obsidian: "#0f171b"
  workbench-surface: "#162127"
  workbench-elevated: "#1d2b33"
  instrument-well: "#0b1114"
  instrument-ink: "#f1f5f7"
  instrument-secondary: "#b9c8cf"
  instrument-muted: "#8296a0"
  status-ok-light: "#137a57"
  status-ok-light-text: "#0e6346"
  status-ok-dark: "#34d399"
  status-warn-light: "#a16207"
  status-warn-light-text: "#854d0e"
  status-warn-dark: "#f0b44c"
  status-fault-light: "#b8323c"
  status-fault-light-text: "#9f1f2a"
  status-fault-dark: "#f0747d"
  telemetry-blue: "#38bdf8"
typography:
  display:
    fontFamily: "\"Archivo\", \"IBM Plex Sans\", \"IBM Plex Sans Fallback\", system-ui, -apple-system, \"Segoe UI\", sans-serif"
    fontSize: "clamp(2.25rem, 1.6rem + 2.25vw, 3.45rem)"
    fontWeight: 600
    lineHeight: 1.08
    letterSpacing: "-0.038em"
  kpi:
    fontFamily: "\"IBM Plex Mono\", ui-monospace, \"SFMono-Regular\", Menlo, Consolas, monospace"
    fontSize: "clamp(2.25rem, 1.85rem + 1.35vw, 3rem)"
    fontWeight: 500
    lineHeight: 1
    letterSpacing: "0em"
  headline:
    fontFamily: "\"Archivo\", \"IBM Plex Sans\", \"IBM Plex Sans Fallback\", system-ui, -apple-system, \"Segoe UI\", sans-serif"
    fontSize: "clamp(1.5rem, 1.25rem + 0.9vw, 2.05rem)"
    fontWeight: 600
    lineHeight: 1.18
    letterSpacing: "-0.028em"
  metric:
    fontFamily: "\"Archivo\", \"IBM Plex Sans\", \"IBM Plex Sans Fallback\", system-ui, -apple-system, \"Segoe UI\", sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-0.02em"
  title:
    fontFamily: "\"Archivo\", \"IBM Plex Sans\", \"IBM Plex Sans Fallback\", system-ui, -apple-system, \"Segoe UI\", sans-serif"
    fontSize: "clamp(1.125rem, 1.05rem + 0.25vw, 1.25rem)"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.015em"
  lead:
    fontFamily: "\"IBM Plex Sans\", \"IBM Plex Sans Fallback\", system-ui, -apple-system, \"Segoe UI\", sans-serif"
    fontSize: "clamp(1.0625rem, 1.01rem + 0.2vw, 1.125rem)"
    fontWeight: 400
    lineHeight: 1.58
    letterSpacing: "0em"
  body:
    fontFamily: "\"IBM Plex Sans\", \"IBM Plex Sans Fallback\", system-ui, -apple-system, \"Segoe UI\", sans-serif"
    fontSize: "clamp(1rem, 0.98rem + 0.1vw, 1.0625rem)"
    fontWeight: 400
    lineHeight: 1.56
    letterSpacing: "0em"
  ui:
    fontFamily: "\"IBM Plex Sans\", \"IBM Plex Sans Fallback\", system-ui, -apple-system, \"Segoe UI\", sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 500
    lineHeight: 1.25
    letter-spacing: "0em"
  small:
    fontFamily: "\"IBM Plex Sans\", \"IBM Plex Sans Fallback\", system-ui, -apple-system, \"Segoe UI\", sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
  label:
    fontFamily: "\"IBM Plex Sans\", \"IBM Plex Sans Fallback\", system-ui, -apple-system, \"Segoe UI\", sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: "0em"
  micro:
    fontFamily: "\"IBM Plex Mono\", ui-monospace, \"SFMono-Regular\", Menlo, Consolas, monospace"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "0.08em"
  mono:
    fontFamily: "\"IBM Plex Mono\", ui-monospace, \"SFMono-Regular\", Menlo, Consolas, monospace"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: "0em"
rounded:
  button: "4px"
  card: "6px"
  panel: "8px"
spacing:
  gutter-x: "clamp(18px, 4vw, 48px)"
  band-y: "clamp(48px, 5.5vw, 84px)"
  band-y-tight: "clamp(32px, 3.5vw, 52px)"
  panel-pad: "20px"
  card-gap: "10px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-ink}"
    rounded: "{rounded.button}"
    padding: "10px 20px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.primary-ink}"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.graphite-ink}"
    rounded: "{rounded.button}"
    padding: "10px 20px"
    height: "44px"
  nav-link:
    backgroundColor: "transparent"
    textColor: "{colors.muted-slate}"
    rounded: "{rounded.button}"
    padding: "8px 12px"
    height: "44px"
  status-card:
    backgroundColor: "{colors.workbench-surface}"
    textColor: "{colors.instrument-ink}"
    rounded: "{rounded.card}"
    padding: "9px 13px"
  input-field:
    backgroundColor: "{colors.instrument-well}"
    textColor: "{colors.instrument-ink}"
    rounded: "{rounded.button}"
    padding: "8px 10px"
    height: "40px"
  state-tag:
    backgroundColor: "{colors.slate-surface}"
    textColor: "{colors.primary}"
    rounded: "{rounded.button}"
    padding: "4px 9px"
  zone-panel:
    backgroundColor: "{colors.workbench-surface}"
    textColor: "{colors.instrument-ink}"
    rounded: "{rounded.panel}"
    padding: "20px"
---

# Design System: Knee-CPM Monitor

## Overview

**Creative North Star: "The Calibrated Lab Instrument"**

Knee-CPM Monitor pairs the quiet clarity of a clinical laboratory notebook with the glare-free precision of a dark surgical oscilloscope workbench. Public explanatory routes (`Home`, `How It Works`, `About`) settle onto cool daylight paper grounds layered with subtle clinical teal ambient depth and crisp hairline divisions, welcoming students, physiotherapists, and general visitors without intimidation.

Entering the operational monitoring route shifts the entire shell—navigation bar, workbench grid, and footer—into a deep obsidian instrument canvas illuminated by restrained clinical teal accents, tabular monospace telemetry readouts, and responsive kinematics. Violet, lavender, and pink tones are strictly excluded, and decorative bounce, marketing glassmorphism, or fabricated clinical hardware claims are rejected.

**Key Characteristics:**
- **Clinical Lab Hybrid Dual-Ground Architecture**: Calm cool-slate daylight surfaces for explanation shifting cohesively into a deep obsidian workbench for live monitoring.
- **Tabular Monospace Instrumentation**: Crisp numeric stability (`tabular-nums`) across real-time degree readouts, ROM scales, sample inspection pills, and chart ticks.
- **Tactile Sharp Precision**: Tight `4px`–`8px` corners paired with explicit `1px` borders and compositor-only micro-interactions (`<= 200ms`).
- **Hardware Honesty**: Diagrams, status cards, and plots separate simulated demonstrations from physical sensor readings cleanly and depict only physically connected electronics.

## Colors

The palette anchors calm cool-white slate grounds on one coherent clinical teal accent that adapts luminance cleanly across light daylight and dark workbench contexts.

### Primary
- **Deep Clinical Teal** (`primary`): Core action tint on editorial buttons, active navigation underlines, focused diagram stages, scroll progress bar, and light-mode technical tags where calm medical authority is required.
- **Deep Teal Pressed** (`primary-hover`): Hover and active darkening step for light-ground primary actions, reinforcing crisp button step feedback.
- **Surgical Telemetry Teal** (`dark-accent` / `dark-accent-bright`): High-contrast trace stroke, active goniometer arm highlight, cursor spotlight tint, and active dark-ground emphasis on the monitoring console.

### Secondary
- **Validated Emerald** (`status-ok-light` / `status-ok-dark`): Confirms live device connections, valid minimum bounds, active calibration readiness, and zero-error hardware states.
- **Simulation Amber** (`status-warn-light` / `status-warn-dark`): Flags standalone browser simulation mode, paused sessions, connecting handshakes, imported read-only CSV traces, and sample pins.
- **Fault Crimson** (`status-fault-light` / `status-fault-dark`): Signals validation errors, magnet loss, timeout disconnects, and stop commands cleanly alongside explicit inline text.
- **Active Trace Azure** (`telemetry-blue`): Marks active simulation sensor indicator states during motion synthesis.

### Neutral
- **Editorial Daylight Paper & Slate** (`clinical-paper`, `slate-surface`, `elevated-white`): Base off-white canvas (`#f7f9fa`) alternating with soft cool slate bands (`#ecf0f2`) and elevated white cards (`#ffffff`) layered with subtle radial teal light.
- **Charcoal Slate Ink Scale** (`graphite-ink`, `secondary-slate`, `muted-slate`): High-contrast dark ink hierarchy (`#1f3038` down to `#5d6b72`) preserving WCAG AA legibility across editorial prose and labels.
- **Obsidian Instrument Surfaces & Light Inks** (`workbench-obsidian`, `workbench-surface`, `workbench-elevated`, `instrument-well`, `instrument-ink`, `instrument-secondary`, `instrument-muted`): Deep dark-teal slate layers (`#0b1114`–`#1d2b33`) hosting high-contrast plots and off-white readouts (`#f1f5f7`–`#8296a0`).

### Named Rules
**The Dual-Ground Isolation Rule.** Never inject violet, lavender, or pink colors anywhere across light or dark surfaces; keep all ambient radials, spotlights, and traces derived strictly from the single Clinical Teal axis and neutral slates.

**The Semantic Color Discipline Rule.** Reserve amber, emerald, and crimson strictly for real device, calibration, or simulation state feedback—never for decorative badges or hero emphasis.

## Typography

**Display Font:** `"Archivo"` (paired with `"IBM Plex Sans"`, metric-matched `"IBM Plex Sans Fallback"`, and system sans fallback)
**Body Font:** `"IBM Plex Sans"` (with `"IBM Plex Sans Fallback"`, `system-ui`, sans-serif fallback)
**Label/Mono Font:** `"IBM Plex Mono"` (with `ui-monospace`, `"SFMono-Regular"`, `Menlo`, `Consolas`, monospace fallback)

**Character:** Precision instrumentation display (`Archivo` at weight `600`) paired with humanist clinical legibility (`IBM Plex Sans`) and laboratory tabular alignment (`IBM Plex Mono`) across an 11-token semantic scale (`display`, `kpi`, `headline`, `metric`, `title`, `lead`, `body`, `ui`, `small`, `label`, `micro`) with light-on-dark leading/tracking compensation inside Monitoring (`line-height: 1.62`, `letter-spacing: 0.008em`).

### Hierarchy
- **Display** (`600`, `clamp(2.25rem, 1.6rem + 2.25vw, 3.45rem)`, `1.08` line-height): Main hero and page headers in `"Archivo"` balanced (`text-wrap: balance`) with tight display tracking (`-0.038em`).
- **KPI Readout** (`500`, `clamp(2.25rem, 1.85rem + 1.35vw, 3rem)`, `1.0` line-height): Tabular primary angle telemetry readouts on Home Snapshot and Monitoring (`IBM Plex Mono`).
- **Headline & Metric** (`500`, `clamp(1.5rem, 1.25rem + 0.9vw, 2.05rem)` / `1.5rem`): Editorial band `H2` headers and compact Monitoring workbench title / cycle counters.
- **Title & Lead** (`500` `clamp(1.125rem, 1.05rem + 0.25vw, 1.25rem)` / `400` `clamp(1.0625rem, 1.01rem + 0.2vw, 1.125rem)`): Zone headers and intro leads capped to readable line measures.
- **Body & UI** (`400` `clamp(1rem, 0.98rem + 0.1vw, 1.0625rem)` / `0.9375rem`): Editorial prose maintains a `16px` (`1rem`) minimum floor capped at `58ch`–`66ch` with `text-wrap: pretty`, while primary nav/buttons sit cleanly at `0.9375rem`.
- **Small, Label & Micro** (`0.875rem` / `0.8125rem` / `0.75rem`): Form controls, alerts, monospace badges, and uppercase micro-labels enforce a `12px` (`0.75rem`) legibility floor.
- **Monospace Telemetry** (`500`, `0.8125rem`, `1.25` line-height): Angle readouts, ROM ticks, `I²C`/`GPIO` register tags, timestamps, and chart inspection pills with `tabular-nums`.

### Named Rules
**The Tabular Stability Rule.** Every changing numeric value—sensor degrees, cycle counts, session timers, and canvas sample readouts—uses `tabular-nums` in `"IBM Plex Mono"` so digits never jitter horizontally at 10 Hz refresh.

## Layout

Content across every route locks to a single centered horizontal alignment rail (`max-width: 1280px` with responsive viewport edge gutters from `18px` to `48px`), ensuring identical left and right edges from the sticky top header through editorial bands and the telemetry workbench down to the global safety footer. Vertical rhythm alternates daylight grounds cleanly using generous vertical band spacing (`48px`–`84px`) and generous top air (`28px`–`44px`) between page introductory leads and two-column dossier grids.

Across viewports (`1440px`, `1024px`, `768px`, `390px`), multi-column monitoring zones collapse gracefully from a asymmetric chart-and-counters workbench (`1120px` and above) to single-column full-width zones below `1120px`, while the monitoring toolbar separates the mode switcher cleanly from its three dedicated status indicator cards (`repeat(3, minmax(156px, 1fr))` on desktop/tablet; clean full-width stacked rows on mobile `<= 640px`). Sticky header navigation anchors apply explicit `scroll-margin-top` clearance (`72px + 20px`), and root overflow uses `overflow-x: clip` rather than `hidden` so sticky chrome holds seamlessly.

### Named Rules
**The Equal Rail Alignment Rule.** Every section, card ledger, workbench zone, header wrap, and footer strip aligns cleanly to the unified `1280px` container edges without orphaned indented containers or horizontal scroll overflow.

## Elevation & Depth

Surfaces rely primarily on layered tonal depth—contrasting subtle daylight slate steps, deep obsidian wells (`#0b1114`), gentle ambient clinical radial gradients, and `1px` structural hairline borders—rather than heavy drop shadows. Resting cards remain completely flat; elevation shadows and subtle border lighting emerge strictly for elevated feedback overlays (scrolled sticky header, floating Back-to-Top pill, hover chart tooltip, and non-blocking toast stack) plus a pointer-only radial ambient spotlight (`hover: hover` and `pointer: fine`) hovering gently above background surfaces without occluding interactive chrome.

### Shadow Vocabulary
- **Segmented Active Pill Light Shadow** (`box-shadow: 0 1px 2px rgba(15, 23, 27, 0.08)`): Separates the sliding active thumb inside light daylight segmented switches.
- **Scrolled Light Header Elevation** (`box-shadow: 0 4px 18px rgba(15, 23, 27, 0.065)`): Grounds the translucent sticky header once page scroll passes `12px`.
- **Scrolled Dark Workbench Header** (`box-shadow: 0 4px 20px rgba(0, 0, 0, 0.34)`): Deepens header separation above scrolling dark telemetry instruments.
- **Floating Action Pill Shadow** (`box-shadow: 0 6px 18px rgba(15, 23, 27, 0.12)` light / `0 8px 20px rgba(0, 0, 0, 0.34)` dark): Lifts the floating `44×44px` Back-to-Top action cleanly clear of content.
- **Transient Toast Stack Shadow** (`box-shadow: 0 10px 26px rgba(0, 0, 0, 0.24)`): Detaches bottom-corner status alerts cleanly from dense monitoring zones.

### Named Rules
**The Tonal At-Rest Rule.** Structural cards, workflow panels, and instrumentation zones sit flat on crisp `1px` hairlines at rest; drop shadows are reserved strictly for scrolled headers, sliding thumbs, tooltips, and transient overlays.

**The Restrained Motion & Reduced-Motion Rule.** Transitions animate compositor-friendly `transform` and `opacity` (or explicit color/border rules—never `transition: all`), pointer spotlight tracking runs via `requestAnimationFrame` only on fine hover pointers, and `@media (prefers-reduced-motion: reduce)` immediately disables scroll reveals, ambient drift, spotlight, route fade transitions, and signal bus pulses.

## Shapes

The geometric vocabulary is purposefully architectural and sharp (`data-radius="sharp"`): small inline controls, badges, segmented buttons, and inputs terminate at crisp `4px` radii; telemetry status cards, chart wells, workflow nodes, and toast notifications step to `6px`; and major instrumentation zones and interactive detail bays frame cleanly at `8px`. Structural editorial lists (capability columns, ruled FAQ entries, development ledgers) lean on crisp continuous `1px` horizontal or vertical borders rather than soft floating bubble cards.

## Components

Every interactive trigger maintains a minimum `44px` hit height (compact inline controls like numeric config fields enforce `>= 40px`), high-contrast `:focus-visible` `2px` clinical teal focus outlines, smooth hover lifts (`translateY(-1px)`), and clean tactile press compression (`translateY(1px) scale(0.985)`).

### Buttons
- **Shape:** Sharp precision rectangle (`4px` radius), monospace or clean UI Sans medium (`500`) label with `>= 44px` touch target height.
- **Primary:** Solid deep Clinical Teal (`#0d7480`) fill with crisp white text (`#ffffff`) on editorial pages (`10px 20px` padding), stepping to darkened teal (`#0a5f69`) and `-1px` lift on fine hover; inverted bright teal fill (`#2ec4b6`) with obsidian ink (`#0b1114`) inside dark instrument surfaces.
- **Secondary:** Hairline bordered button (`1px` subtle slate stroke) on transparent background; shifts surface fill and high-contrast border on hover, compressing cleanly on active click.
- **Action / Toolbar Controls:** Compact dark-surface action buttons (`8px 13px` padding, `4px` radius) and `44px` min-height pause/play diagram controls with monospaced text.

### Status Badges & State Tags
- **Style:** Sharp `4px`-radius inline monospace tags (`4px 9px` padding, `0.78rem`) plus dedicated structured `.status-card` telemetry boxes (`6px` radius, `9px 13px` padding) containing an uppercase micro-label (`>= 0.72rem` / `11.5px`) above an LED indicator dot and state text.
- **State:** Mapped strictly to `data-state` (`active`/`online`/`ready` → teal/emerald tint; `connecting`/`waiting`/`sim`/`paused` → warm amber tint; `error`/`offline` → muted crimson tint) with full-perimeter semantic hairline borders (never rounded side-tab accent bars).

### Cards / Containers
- **Corner Style:** `6px` radius for stage cards, LED readouts, summary metrics, and control bays; `8px` radius for primary `.zone` instrument containers and interactive detail panels.
- **Background:** Crisp elevated white (`#ffffff`) or cool slate on daylight routes; translucent deep slate (`rgba(20, 31, 37, 0.9)`) and inset obsidian (`#0b1114`) inside Monitoring so ambient dark-teal gradients remain visible between modules.
- **Shadow Strategy:** Flat `1px` structural borders at rest; subtle border highlight on `:focus-within`; elevation shadows omitted on container blocks.
- **Internal Padding:** `16px 20px` on interactive detail panels and guides; `18px`–`20px` across workbench zones and goniometer columns.

### Inputs / Fields
- **Style:** Recessed obsidian well (`#0b1114`) with `1px` subtle light border, crisp `#f1f5f7` text, `4px` corner radius, and `40px` minimum height (`8px 10px` padding).
- **Focus:** `2px` high-contrast outline (`#64e3d6` in dark workbench, `#0d7480` on daylight pages) offset crisp `2px` clear of borders.
- **Error / Disabled:** Instant red hairline border switch paired with a persistent accessible inline error container right inside the parameter bay plus non-blocking alert toast.

### Navigation
- **Header Chrome & Sliding Bar:** Single sticky header switching color seamlessly between light daylight slate and dark obsidian monitoring; `.nav-active-indicator` slides GPU-accelerated (`translate3d`) beneath active routes across both single-row desktop links (`72px` header height) and wrapped mobile/tablet links without duplicate CSS borders.
- **Segmented Mode & Audience Switches:** Track container (`4px` radius, `3px` inner pad) housing a sliding indicator thumb beneath `Mode Umum`/`Mode Teknis`, `ID`/`EN`, `Mode Simulasi`/`Mode Perangkat`, and cycle speed buttons.

### Telemetry Status Cards & Chart Plot
- **Three-Card Telemetry Strip:** Dedicated `SISTEM`, `MONITORING`, and `SENSOR` cards cleanly detached from the Simulation/Hardware switcher, switching cleanly from a 3-column horizontal grid on desktop/tablet into three balanced single-row cards on mobile viewports (`<= 640px`).
- **Calibrated Goniometer Canvas & Readout Pill:** HiDPI angle chart (`0°–90°` major grid every `30°`, minor subdivisions every `15°` and `5s`), dashed min/target boundary badges, interactive hover/tap crosshair, gold click-pinned sample markers, and companion monospaced readout strip below.

## Do's and Don'ts

### Do:
- **Do** keep `Mode Umum` explanations calm, plain, and editorial on daylight grounds while isolating dark high-contrast instrument density inside `#/monitoring`.
- **Do** preserve exact tabular numeric formatting (`IBM Plex Mono`, `tabular-nums`) and `0°–90°` flexion/extension geometry across SVG diagrams, ROM bars, and canvas waveforms.
- **Do** pair every interactive action button, segmented switch, and link with a minimum `44px` hit target, explicit hover/active press feedback (`<= 200ms`), and `@media (prefers-reduced-motion: reduce)` parity.
- **Do** wrap long external reference URLs cleanly (`overflow-wrap: anywhere`) and enforce `overflow-x: clip` on `html` and `body` to guarantee zero horizontal scroll across desktop (`1440×900`), laptop (`1024×768`), tablet (`768×1024`), and mobile (`390×844`).

### Don't:
- **Don't** introduce purple, lavender, or pink hues, ungrounded glassmorphism blobs, bouncy keyframes, or `transition: all`.
- **Don't** cram `SISTEM`, `MONITORING`, and `SENSOR` statuses into one single long badge or hide the telemetry strip on mobile screens.
- **Don't** add drop-shadow color glows (`dark-glow` halos) around dark-mode cards or progress bars, or place rounded left accent bars ("side-tab stripes") on notification cards.
- **Don't** render fake telemetry curves, tooltips, or live hardware labels when offline, and never surface stock prototype photos or uninstalled servo controls.
