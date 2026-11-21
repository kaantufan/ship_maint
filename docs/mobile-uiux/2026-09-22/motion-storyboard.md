# Motion storyboard — original UXPlan M01–M14

This aligns to `22-09UI/UXPlan.md` §8.2. Durations are design targets, not observed measurements. Current implementation evidence is limited to same-screen card-list/runner radius+opacity and press/state feedback; not every storyboard item is implemented or native-validated. No geometry morph, overlay, exit retention, or animation-driven domain callback is claimed.

| ID | Original-plan intent | Design / reduced motion / cancellation | Current evidence and residual |
|---|---|---|---|
| M01 | Press/focus acknowledgement | 100–150 ms color/opacity, optional tiny scale; immediate outline/color; disabled means no mutation | Shared press feedback/source tests; native target-size/feel unverified |
| M02 | Checkbox/answer selection | 150–220 ms fill/icon; immediate icon+text; reflect real local state and revert to error if rejected | Source runner behavior/contracts; native task verification open |
| M03 | Tab/filter selection | 150–200 ms indicator; immediate selected state; targets/labels stay fixed | Source presentation; role/device validation open |
| M04 | Work card → detail, preserve context | 280–350 ms container and text crossfade; direct detail; same scope/valid geometry, rapid back cancels | Current same-screen radius+opacity only; not measured geometry morph; physical 100-transition gate open |
| M05 | Guided step | 180–240 ms low-distance/opacity; immediate step and focus; answer must be durably saved first | Source controls/tests; native persistence/focus unverified |
| M06 | Filter/facility/sync panel | 220–300 ms panel/backdrop; immediate; focus enters panel and returns to safe opener | No overlay/exit retention claim; panel native gate open |
| M07 | QR → authorized result card | 240–300 ms under stable viewfinder; immediate result; only authorized result, scan is not success | Preview camera disabled; native camera flow not passed |
| M08 | Existing capture / conditional record preview | 220–300 ms limited container; direct preview; preserve capture owner/guard | No encrypted-record thumbnail/decrypt ability claimed; native capture open |
| M09 | Save → local/queued/server result | 150–220 ms icon/label/container; immediate accurate state; real receipt only | 11-locale source labels/contracts and Android tablet UI passed; final DB operation hash failed. Receipt UI is immediate, not a completed status morph |
| M10 | Inline error/help | 150–200 ms opacity in stable region; immediate error; announce/focus once, no shake | Source presentation; screen-reader behavior unverified |
| M11 | Loading → content | Brief opacity with stable skeleton size; static skeleton + text; no artificial delay | Source quality only; native timing/profile open |
| M12 | New notification/badge | 100–150 ms changed item only; immediate; no repeat on poll | No polling/replay claim; device notification gates open |
| M13 | Theme change | 150–200 ms color transition; immediate tokens; no network/remount | Theme remains deliberately in settings; native contrast/transition not measured |
| M14 | Critical auth/scope change | Remove content immediately and show safe target; same; never wait for decorative close | Fail-closed source behavior; native auth/scope transitions unverified |

Global: one dominant motion at a time; no confetti/overshoot for critical actions; list changes must not displace the read row; progress only when real total exists. Reduced-motion event/query race, busy merge and no-replay source tests exist; native lifecycle/cancellation and VoiceOver/TalkBack remain open. Android root-stack `animation: none` is retained.
