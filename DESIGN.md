---
version: 1
name: INFOtype Soft Pastel Workspace
description: A modern, rounded personal workspace with warm white surfaces, readable Korean typography, gently varied pastel accents, and a useful at-a-glance daily dashboard.
colors:
  background: "#faf9f7"
  surface: "#ffffff"
  sidebar: "#f6f4f0"
  text: "#34332f"
  text-secondary: "#77746e"
  border: "#eae7e1"
  blue: "#eaf2fb"
  mint: "#eaf5ee"
  peach: "#f9eeeb"
  lavender: "#f1eef7"
  butter: "#fbf2df"
  teal: "#e8f5f3"
  accent: "#6d91c7"
typography:
  body-family: '"Gowun Dodum", -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'
  heading-family: '"Jua", "Gowun Dodum", -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'
  page-title: { size: "29–35px", weight: 680, line-height: 1.2 }
  section-title: { size: "20px", weight: 650, line-height: 1.4 }
  body: { size: "15.5px", weight: 400, line-height: 1.6 }
  caption: { size: "12–13px", weight: 400, line-height: 1.45 }
radius:
  large-card: "18px"
  controls: "10–12px"
  schedule-row: "12–14px"
spacing:
  small: "8px"
  medium: "12px"
  large: "18px"
  section: "24px"
principles:
  - "Make it feel like a personal tool someone uses every day, not a generated admin dashboard."
  - "Use pastel colors as meaning: class blue, recurring mint, task butter, meal lavender, change peach, external calendar teal."
  - "Keep text high-contrast on pastel surfaces; never use pale text on pale colors."
  - "Use rounded corners consistently, but reserve pill shapes for chips and statuses."
  - "Use Pretendard for clear Korean text and a restrained typographic hierarchy."
  - "Prioritize today's schedule, open tasks, study summary, and upcoming assessments on the first screen."
  - "Use short labels, useful whitespace, and natural information density. Avoid giant decorative hero cards."
  - "Preserve source calendar colors when rendering imported events."
  - "Keep the mobile layout readable, safe-area-aware, and touch friendly."
  - "Loading, empty, no-results, and network errors must be distinct."
  - "Never silently change user data while opening or rendering a page."
---

# INFOtype design direction

INFOtype is a personal command centre for school, time, studying, tasks, assessments and projects. Its first screen should answer: **What do I have today? What do I need to finish? What is coming up next?**

## Visual language

Use a warm near-white canvas, clean white surfaces and a quiet warm-grey sidebar. The color language is pastel and semantic rather than decorative: sky blue for school, mint for recurring lessons, butter yellow for tasks, lavender for meals and study, peach for changes and rose for assessments. External calendar colors are preserved.

Gowun Dodum is the preferred body font for rounded, legible Korean text; Jua is used sparingly for headings and key numbers. Keep the hierarchy crisp: clear section names, body text around 15–16px and readable metadata at 12px or larger. Use warm dark text for contrast.

Cards are rounded (about 18px), schedule rows are 12–14px rounded, and controls are 10–12px rounded. Only small tags and date chips use full pill shapes. Use soft borders and very subtle hover changes rather than generic gradient hero panels or heavy shadows.

## Dashboard composition

The greeting and four compact pastel summary tiles sit above the day view. The selected-day schedule is the visual anchor. Tasks and approaching deadlines sit alongside it on desktop and below it on a narrow phone. Schedule rows retain readable time, event title, category, and state. Keep line lengths short and separate groups with whitespace.

## Functional guardrails

- Loading, empty, and failed requests must be visually distinct.
- Offer retry on data failures.
- Do not make scheduling changes merely because the user opened the app.
- Preserve imported calendar colors, existing accounts, passkeys, integrations, and stored data.


## Final interaction and task treatment

- Use Pretendard Variable for tabs, navigation, form fields, buttons, time/date controls, numeric metadata and task interactions. Keep the rounded display/body face limited to calmer reading surfaces and headings.
- Interactive controls have a clear hover, active, disabled, and keyboard-focus state. Avoid oversized playful buttons.
- Form fields use consistent 42px minimum height, subtle borders and a visible blue focus ring. Date and time values use tabular numerals.
- Task sub-items appear as small inline check chips below their parent task. Each sub-item can be completed independently and persists through the existing task update API.
- Keep spacing generous but purposeful: 8px between related controls, 14–18px within a card, and 20–24px between major sections. On small phones, stack actions and collapse timeline columns rather than squeezing text.
