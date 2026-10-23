---
version: 1
name: INFOtype Notion Workspace
description: A calm, database-first personal workspace for daily planning, school, study, projects, files and notes. Notion-inspired utility UI with readable Korean typography, restrained property colors and responsive navigation.
colors:
  background: "#ffffff"
  sidebar: "#f7f6f3"
  surface: "#ffffff"
  surface-muted: "#fbfbfa"
  surface-subtle: "#f7f6f3"
  text: "#37352f"
  text-secondary: "#787774"
  text-tertiary: "#9b9a97"
  border: "#e9e9e7"
  border-strong: "#d8d7d3"
  accent: "#2383e2"
  accent-soft: "#e8f2fc"
  danger: "#d44c47"
  warning: "#b97822"
  success: "#448361"
typography:
  family: '"Pretendard Variable", Pretendard, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  page-title: { size: "32px", weight: 650, line-height: 1.22, tracking: "-1px" }
  section-title: { size: "21px", weight: 650, line-height: 1.35 }
  body: { size: "15px", weight: 400, line-height: 1.55 }
  caption: { size: "12px", weight: 400, line-height: 1.45 }
radius:
  page-panel: "7px"
  input: "5px"
  pill: "9999px"
spacing:
  xsmall: "4px"
  small: "8px"
  medium: "12px"
  large: "16px"
  section: "24px"
interaction:
  target-minimum: "40px desktop / 44px mobile"
  focus-ring: "2px solid accent"
  motion: "subtle; respect prefers-reduced-motion"
principles:
  - "Readable content first; avoid marketing-style hero panels."
  - "Use white pages and a warm-grey navigation sidebar."
  - "Prefer simple database rows, slim dividers and compact utility controls."
  - "Use muted multi-colour property tags; preserve imported calendar colours."
  - "Use Pretendard for Korean text with a clear title/body hierarchy."
  - "Long labels must wrap or truncate inside their container, never escape the viewport."
  - "Mobile navigation, dialogs, calendars and tables must work in safe-area viewports."
  - "Loading, empty and error states are distinct; offer retry when possible."
  - "Never silently change user data while rendering or merely opening a page."
---

# INFOtype design rules

INFOtype is a personal command centre, not a public marketing site. Its job is to help a person know **what is happening, what needs to be done next, and where school, study and project information lives**.

## Page architecture

- **Today** is the start page: current schedule, remaining tasks, study progress, deadlines and available time.
- **Schedule** merges school timetable, recurring lessons, one-off changes, personal tasks and selected imported calendars. Original imported calendar colours are data and must remain intact.
- **Tasks** is a database view grouped by date with quick add, completion, priority and optional project/assessment links.
- **Assessments and grades** track deadlines, preparation progress, submissions and weighted score inputs.
- **Projects** are pages with properties, a block-based body, dated logs, related files, tasks and notes.
- **Study, notes, files, mail and school data** are related parts of the same personal workspace. Provide clear empty states and visible connection status.

## Visual system

Use a white document canvas and warm-grey sidebar (#f7f6f3), dark warm text (#37352f), muted secondary text (#787774), hairline borders (#e9e9e7), and one primary interaction blue (#2383e2). Status colours can be muted and semantic. Avoid gradients, bright rainbow backgrounds, large rounded pill controls, excessive shadows and stacked decorative cards.

Pretendard is the preferred Korean typeface, with Inter and the system sans-serif stack as fallbacks. Headings should be confident but compact; body text must be highly legible. Buttons and fields should resemble quiet database utilities. Use simple rows, subtle hover fills, restrained selection state and consistent spacing.

## Responsive behavior

Desktop uses a persistent navigation sidebar; phones use the safe-area-aware header and bottom navigation. Menus and dialogs must fit inside the viewport and remain scrollable. Database tables and Kanban boards may scroll horizontally rather than compressing content to unreadable widths. Keep controls reachable by touch and provide visible keyboard focus.

## Data and interaction guarantees

- Loading, empty, no-results and error states are different states.
- Failed requests must not look like an empty database; provide a retry action where practical.
- Never modify or re-time a task simply because the user opened the app.
- Save success, validation errors and required authentication must be explicit.
- Preserve existing accounts, passkeys, integrations and persisted data during UI work.
