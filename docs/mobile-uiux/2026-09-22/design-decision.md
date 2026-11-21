# T02 visual study — design decision

## Decision

Select **A/B hybrid**: A is the default information architecture (readable stacked task cards), while B supplies the execution moment (one selected checklist question, one deliberate primary next action, and a secondary context rail). C remains a real study direction, not a cosmetic variant: it uses a compact master-detail split for high-density/tablet work.

The hybrid is chosen because technicians need scanability before selection and low-distraction focus after selection. The selected question stays visible without hiding the assigned-work context. The primary action is visibly disabled in this presentation-only harness; it does not imply approval or successful submission.

## Why the rejected A/B/C was superficial

The former B only added a left border and the former C only constrained max width. Those changes did not alter grouping, hierarchy, selection behavior, or task density. The study now changes layout structure: A stacked cards, B focus-plus-context, C master list plus detail panel. All directions use the same assigned/checklist/queued/review data and the existing `CachedAssignedWork` fields; no due date was invented.

## Limitations

This is a browser presentation study, not native proof, a usability result, or an approval workflow. Data is synthetic, memory-only, and timestamps are not rendered as a receipt/success claim. Native camera, SQLite, secure storage, system bars, OS text scaling, screen protection, and device accessibility behavior require native/device validation. No screenshot review is claimed here.
