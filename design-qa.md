# Daily Work + Guided Focus — Design QA

Review date: 2026-09-05. Status: **approved direction implemented in the existing React Native components; browser presentation evidence reviewed; native and release gates remain open**. This document records the visual iteration and its limits. It is not a native acceptance receipt or store-readiness declaration.

## Approved references and scope

The user selected the light Daily Work direction together with Guided Focus. The two selected source images are **853 × 1844**:

- [Daily Work light reference](/Users/kaantufan/.codex/generated_images/01a06ffa-8088-76f3-bdd2-98c08487c5fe/exec-146b1425-e84f-4116-bb82-2d33804abce2.png).
- [Guided Focus reference](/Users/kaantufan/.codex/generated_images/01a06ffa-8088-76f3-bdd2-98c08487c5fe/exec-e3b254a7-e4d6-495b-bc08-7e59fa4185b7.png).

The [dark alternative](/Users/kaantufan/.codex/generated_images/01a06ffa-8088-76f3-bdd2-98c08487c5fe/exec-d28d1ff0-aaa2-4edc-a521-884872f5645b.png) was also inspected for comparison; it is not the selected home-screen composition. Existing dark-theme support remains a separate regression surface.

Implementation uses the shared light palette (`#F3F6F9` background, `#142438` text, `#0A5A70` action, white action text), rounded white cards, a prominent assigned work item, compact secondary work rows, visible facility/connectivity context and one checklist question at a time. The selected image guides hierarchy, spacing and emphasis; its sample data and depicted completion state are not product requirements.

## What the screenshots actually prove

The [presentation harness](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/design-preview/README.md) renders the actual React Native `AppScaffold`, `OperationalContext`, `AssignedWorkList`, `WorkExecutionRunner`, `MobileSignIn` and navigation presentation through React Native Web. It imports the production tokens, translations, bundled brand image and Ionicons glyphs. The [Vite configuration](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/design-preview/vite.config.mjs) supplies browser-only runtime, safe-area, icon and capture adapters outside the Expo Router entry graph.

All work, facility and principal examples are synthetic. Draft changes live in preview memory and reset on reload; this is not SQLite, encryption or durable offline persistence evidence. Sign-in rejects locally. Camera and signature show a device-only boundary and cannot manufacture a valid evidence item. Other tab destinations are disabled in the preview, while the production app retains its real routes and guards. The preview's back action is also synthetic; retained-draft navigation in `ProductionMyWork` is covered separately by source/component tests.

The reference images and the final four requested captures were viewed together, followed by the selected-answer, evidence, narrow, dark and wide captures. No new browser or native session was launched for this documentation review. The earlier retained files have `.png` names but their encoded bytes are **JPEG**, as confirmed by file inspection. Original filenames and bytes were preserved; no PNG-format claim is made.

| Retained capture | Size / state | Observed result and boundary |
|---|---|---|
| [Home final](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/home-393-final.png) | 393 × 852, light | Brand, facility/connectivity, one prominent work CTA, two compact additional rows and all five tab labels are visible. No fabricated ongoing-work status is shown. |
| [Guided final at top, 56-point action](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/guided-393-56-final.jpg) | 393 × 852, unanswered first question | Both answers and the disabled Continue control fit above the tab bar after compacting context and progress. The 56-point Continue spans y=680.5–736.5; the tab bar begins at approximately y=766. The lower local-save explanatory line remains in scrollable content and is not fully visible at the top position. |
| [Guided selected answer](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/guided-393-final.png) | 393 × 852, scrolled | “Hayır” is selected with an icon/border cue; Continue is enabled after the preview's in-memory save. The header is partly scrolled out. This is a different scroll/answer state from the top capture and predates the final 56-point primary-action adjustment. |
| [Sign-in final, 56-point action](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/signin-393-56-final.jpg) | 393 × 852, empty form | One title, three labelled fields, password visibility action and the 56-point sign-in CTA are visible. No keyboard, password manager, real credential or authenticated session is shown. |
| [Review overview](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/review-final.png) | 1000 × 1150, two embedded phone panels | Side-by-side Daily Work and Guided Focus comparison, including the preview boundary explanation; retained from before the final 56-point adjustment. Despite its filename, this is **not** a completion-review screen or submission proof. |
| [Evidence step](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/evidence-393.png) | 393 × 852, zero evidence | Step 5/6, an evidence action, an explicit minimum-one requirement and disabled completion review. The preview cannot demonstrate protected evidence creation or a successful submission. |
| [Narrow home](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/home-320.png) / [narrow sign-in](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/signin-320.png) | 320 × 740, light | Home content wraps and continues below the fold; the tab bar remains visible. The sign-in form fits without a keyboard. These captures do not establish native text scaling or complete narrow-screen scroll interaction. |
| [Narrow dark home](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/home-dark-320.png) | 320 × 740, dark | A limited dark-theme presentation check; not a full dark, RTL or accessibility audit. |
| [Wide home capture](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/home-820.png) | 820 × 1180 file | **Superseded invalid capture:** only the upper-left roughly 320 × 740 region contains UI, with black remainder and clipped content. The wrong browser tab received the viewport change. This file is preserved as a capture failure and supplies no tablet PASS evidence. |

The replacement [wide home capture](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/home-820-final.jpg) was independently viewed at **820 × 1180**. It contains the full-width home, three work cards and all five navigation labels. Its [DOM readback](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/home-820-final-dom.json) records `width: 820`, `height: 1180`, `docWidth: 820`, `outside: []`. This closes the browser capture defect and supports this specific home layout without horizontal overflow; it does not establish a native tablet pass or cover every wide-screen workflow.

## Intentional adaptations to the real product

| Reference detail | Implemented adaptation and reason |
|---|---|
| Three illustrated phases: check, photo, send | The representative work has **six actual steps**: three individual questions, editable work details, evidence and review. Overall progress and question progress are separate. Counts derive from the checklist, so a work item with a different checklist does not inherit six fixed steps. |
| Selected “no leak” example | New drafts are unanswered. The real `YES`/`NO` answer contract is translated; selecting “Hayır” answers the actual leak question without pre-answering it or rewriting its semantics. Continue stays disabled until the current answer is saved. |
| Pump/filter illustrations and “in progress” text | The real bundled Neryth logo and generic Ionicons are used. A decorative asset illustration is not presented as an actual asset photo, and status is not invented from the mockup. |
| Calendar/date pill | Omitted from the task surface. No sample date or decorative deadline is promoted to real operational information. |
| Photo-only stage | Production retains photo, PDF and signature capabilities when their protection callbacks are available. Current completion validation requires at least one valid protected evidence item; the redesign does not invent a requirement that every item must have all three types. |
| Illustrated tab names | Existing route destinations remain My Work, Work, Assets, Inbox and More, with their real translation keys, role guards and facility scope. The mockup does not authorize replacement routes. |
| Minimal header | Facility, connectivity and pending/error state remain visible. Identity, receipt and synchronization detail can be expanded. Pause/Resume and an explicit return-to-list path are retained. |
| Single Continue action | Checklist Continue, details Continue, evidence review and final local save remain distinct actions. Review allows answers to be edited. “Pending evidence” is not converted to server-applied success. |

The standalone representative component test counts **15 user interactions** against an explicit budget of 16. Earlier budget-only assertions were replaced by actual action counting. Production list selection opens the detail directly, while starting the timer/draft still requires the explicit Start action.

## Iterations and closed presentation findings

1. **Home hierarchy and repetition:** the [initial home](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/home-393-initial.png) repeated the selection instruction and used tall secondary cards, pushing more work below the fold. The final capture removes the repeated instruction, keeps the first CTA prominent and places secondary Open actions beside their labels.
2. **Context and duplicate headings:** identity/sync details moved behind the visible Details action. The selected work surface hides the duplicate outer page heading while preserving facility, connection and pending state. Unauthenticated sign-in has one heading and no operational context block.
3. **Guided vertical fit:** the [intermediate guided capture](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/guided-393-revised.png) placed Continue behind the lower tab boundary. Pause moved alongside the header at normal phone width; overall/question progress share a wrapping row; stage padding and checklist gaps were reduced. The final top capture shows both answers and Continue above the tabs without a fixed maximum content height or clipping strategy.
4. **Answer state:** standard selected/unselected icons supplement the color and border difference. The unanswered final top capture and selected, scrolled capture are intentionally retained separately; the selected reference is not used to justify an enabled unanswered CTA.
5. **Sign-in usability:** field labels, password visibility, password-manager metadata, keyboard Next/Go handling, first-invalid-field focus and synchronous duplicate-submit protection are implemented. Browser captures establish the visual form only; component tests cover handler behavior.
6. **Primary-action height:** the initial 48-point runner primary action differed from the implementation plan. It was raised to 56 without moving Continue behind the 393 × 852 tab bar; the final image and retained DOM rectangle bind this correction.
7. **Evidence and submission truth:** the evidence capture visibly prevents review with zero evidence. Persistence rejection rolls back an optimistic answer and exposes a recoverable error; explicit review/queue actions preserve the draft and evidence scope checks.

## Source mapping

- [Tokens](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/src/design/tokens.json), [AppScaffold](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/src/components/AppScaffold.tsx) and [OperationalContext](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/src/components/OperationalContext.tsx): shared palette, brand, spacing, visible scope/status and expandable details.
- [AssignedWorkList](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/src/components/AssignedWorkList.tsx) and [ProductionMyWork](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/src/components/ProductionMyWork.tsx): work hierarchy, explicit selection, retained draft and production navigation boundaries.
- [WorkExecutionRunner](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/src/components/WorkExecutionRunner.tsx) and [workSteps](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/src/design/workSteps.ts): real question sequence, editable detail fields, evidence, review and persistence-aware progression; domain completion validation remains authoritative.
- [MobileSignIn](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/src/components/MobileSignIn.tsx): labelled inputs, explicit visibility control, keyboard handling and guarded sign-in submission.
- [Routes](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/src/navigation/routes.json): existing production destinations; [preview README](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/mobile/design-preview/README.md): synthetic adapter and device-only boundaries.

## Validation status at this documentation checkpoint

The coordinating task reported **334 component tests, 172 mobile contracts and 1,226 kernel tests passing**, with natural kernel-process exit. These totals describe that validation checkpoint; they are not automatically attributed to later edits or to a future frozen commit. Focused runner tests cover serialization, evidence append/remove races, failed persistence, retry, scope replacement, non-writing roles, explicit start and duplicate Continue handling. The iOS helper diagnostic change separately passed 72 helper/receipt/bounds tests and focused lint; it adds diagnosis, not a native success result.

A later independent review identified a **P2 capture-lifecycle issue**: returning to the list could unmount the camera while photo protection was still consuming its owned plaintext. This is now **closed at source/component level** with synchronous evidence-busy propagation, a guarded browse action, a stable cleanup callback and generation identity across A→B→A scope changes. Two external unsafe-variant tests reproduced early plaintext deletion before protection finished; three final integration race tests cover success, failure and the delayed old-scope completion. The [review and RED/GREEN evidence](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/.git/validation/capture-navigation-race/RESULT.md) records 133 focused tests, typecheck and changed-file lint passing. Root then ran all **24 component suites / 337 tests**, natural exit, after the correction ([log](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source/.git/validation/redesign-components-freeze.log)). Native capture behavior remains a separate device gate.

The 56-point primary-control plan-alignment item is **closed for the inspected runner and sign-in browser surfaces**. The [final guided DOM readback](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/guided-393-56-final-dom.json) independently records a 393 × 852 viewport and Continue at x=33, y=680.5, width=327, height=56. The coordinating task also measured sign-in at y=596–652 (height 56); that sign-in geometry is coordinator-reported, while its final screenshot was independently inspected. Earlier [48-point guided](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/guided-393-top-final.png) and [earlier sign-in](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/signin-393-final.png) captures remain historical evidence. They are not the final primary-control acceptance images.

## Remaining acceptance gates

- Freeze the final source and bind fresh native checks to those exact bytes; the source/component capture-lifecycle correction is closed.
- Extend narrow and wide guided/details/review coverage beyond the retained captures. The corrected 820-pixel home capture closes the capture defect only; native tablet acceptance remains separate.
- Run the updated exact-source Android and iOS native flows, including their preserved answer, evidence, scope, receipt and cleanup assertions. Prior native failures remain failures; browser captures do not replace them.
- Verify native VoiceOver/TalkBack focus delivery, OS 200% text scaling, RTL, keyboard avoidance, password-manager behavior, safe areas, camera/signature capture and app background/foreground transitions on devices.
- Verify real offline persistence, reconnect, protected evidence, signing/provider configuration and physical phone/tablet behavior through their existing release gates.
- Complete account-deletion policy/fulfillment and store/provider/signing requirements before any store-readiness or publication claim.

## Retained final visual hashes

These bind the browser captures reviewed here, not a native package or an immutable source commit. The files remain outside the source worktree.

| Evidence | SHA-256 |
|---|---|
| [home-393-final.png](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/home-393-final.png) | `e32db388f11df58eb28ffb364fbdeeec813de8cd0c4272e152d0894e1761e13e` |
| [guided-393-top-final.png](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/guided-393-top-final.png) | `974046ca025181ea2059e51cf636c0bb4d7b7f4848a07b54f8b3e6018006b26d` |
| [guided-393-final.png](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/guided-393-final.png) | `908574f2bee00810b131561e1ea27d719df797c04c9527b20c17d31b3a078d5e` |
| [signin-393-final.png](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/signin-393-final.png) | `7671adac319616c5234acd5af44aefa7e6adb7c0df213f517d4c6e996ff01a45` |
| [review-final.png](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/review-final.png) | `53377e9d9215677661f0a199cad30d96e8fb8da6373fe3705ebda761f95b2dc1` |
| [home-820-final.jpg](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/home-820-final.jpg) | `2714cd01b1cf47ce00f41bd253b92b95c96c4c3351702068a529f4e0a1bdd631` |
| [home-820-final-dom.json](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/home-820-final-dom.json) | `faaa8bb216d2b2bdaa336b0370845d9763e61628424e82ca736c650ba3ab65e6` |
| [guided-393-56-final.jpg](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/guided-393-56-final.jpg) | `11770754a517c5510e85582fd3e95c8afb63ced1a58ebfda3d5d4fcf3d0752ab` |
| [guided-393-56-final-dom.json](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/guided-393-56-final-dom.json) | `691d7c7c326b0e4b67d7e97f612ad907b85a7a80d37f2cbf9068edbaf3c9ff8b` |
| [signin-393-56-final.jpg](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/design-evidence/signin-393-56-final.jpg) | `403ed26bc5507a48e60645482f0a9e4905a5950cf76620e72817c36abb0c14de` |


## Native keyboard follow-up after the design freeze

The065b9727 simulator build, signing and install passed, but the first native flow failed to dismiss the keyboard after identifier input. Native sign-in submission and work execution were not reached. The [retained result](/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/candidate-ios-evidence-065b9727/RESULT.md) remains FAILED0/10. Source follow-up enables real ScrollView on-drag dismissal and automatic iOS keyboard insets while preserving handled taps and Next/Go. Static review found no duplicate inset in this route; native iOS dismissal and Android drag/CTA/tab behavior require a fresh candidate. Existing browser screenshots have no OS keyboard and do not prove this correction.

## Numeric keyboard follow-up

The f2cbf728 iOS run completed sign-in, facility selection, explicit work start, and three saved checklist answers. It failed after meter input while Maestro attempted to dismiss the decimal keyboard. The retained keyboard has no Done/Return key. Pinned Maestro 2.8 checks a `delete` resource identifier before swiping; this identifier is absent on the retained decimal keyboard. The exact branch taken is not proven by a post-failure hierarchy.

AppScaffold now exposes a localized 48-point minimum **Hide keyboard** action outside its ScrollView while the native keyboard is visible. It calls `Keyboard.dismiss()`, leaves the draft and step untouched, and disappears only after the native hidden event. No autofocus is added. Existing inset and drag handling remains. Only the two numeric-input Maestro steps use this actual control on iOS; Android retains its native dismissal. A further native run is required to verify the fix.

React Native documents [Keyboard.dismiss](https://reactnative.dev/docs/0.86/keyboard) as dismissing the active keyboard and removing focus. A custom InputAccessoryView was avoided because its [documented bottom-tab and multiline limitations](https://reactnative.dev/docs/0.86/inputaccessoryview) overlap this app. The toolbar is absent in closed-keyboard screenshots; RN Web does not emit native keyboard visibility and cannot prove this behavior.

## Secure-unlock safe-area follow-up

The Android f2cbf728 run passed six phone flows, then failed before any typed pending-evidence Retry tap because `Evidence pending` was not visible to Maestro. The same failure hierarchy records the status bar at `[0,0][1080,132]`, the bare gate at `[0,0][1080,475]`, and the enabled Retry action below it. A later retained ADB hierarchy places the heading at `[44,44][1036,115]`, entirely within the status-bar area. The snapshots are distinct acquisitions; there is no complete geometry timeline or usable unprotected screenshot.

The blocked SecureUnlockGate previously rendered a bare card outside AppScaffold. It now owns a SafeAreaView and a padded ScrollView, protecting all screen edges and allowing long/large text to remain reachable. The unlocked child branch, vault state, error handling, Retry label and all native assertions are unchanged. Source component/type/lint/preview checks pass; the correction still requires a fresh native receipt. The current iOS46 run remains bound to its prior source and cannot validate this later change.


## Photo failure feedback and diagnosis

The iOS46 run passed the explicit numeric-keyboard dismissal. After the camera review's Use photo action completed, the app returned to capture with `camera-error-FAILED`; the required `evidence-ready` state was absent. The retained logs cannot identify the failing protection/persistence stage. This is an application failure, not merely a scroll assertion failure. No metadata or encryption cause is claimed without native evidence.

The generic camera error now uses dedicated, translated title and retry instructions in all11locales, with the existing large-text limit. While photo protection is pending, Retake and Cancel are disabled so they cannot delete plaintext still owned by the operation. EN/TR rejection-and-retry tests and a deferred-protection ownership test pass as part of48work-execution component tests. These changes do not weaken metadata inspection or encrypted storage.

A bounded disposable-E2E diagnostic journal records only allowlisted stage/status/error-code values, at most32events. It contains no exception messages, paths, identifiers or image bytes; production uses the disabled sink. The runner preserves recognized evidence error codes through a safe copy, allowing the existing low-storage recovery message to remain reachable. Fresh native evidence is still required to identify and close the iOS photo failure.


## Operational work-list priority

Android f479 passed the previously failing pending-evidence recovery flow, then failed to find the approval work card after selecting Work. The retained hierarchy shows the large request composer occupying the content viewport; approval itself was never tapped. This does not prove an approval mutation or data-loading failure.

Operational users now see their permitted work list before the request composer and request tracking; admin operational summary remains first. Request-only and no-read branches are unchanged. The native approval flow centers the exact work card and Approve control with bounded scrolling, while retaining all visibility, tap and review-receipt assertions. A fresh native run must establish whether the card is loaded and the full approval operation completes.
