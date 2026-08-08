# PDF extraction resource-boundary portability — 2026-08-08

## Decision

The production PDF extractor keeps its isolated child-process boundary and raises only the Linux `RLIMIT_AS` hard ceiling from 1024 MiB to 1536 MiB. The 256 MiB RSS watchdog, 192 MiB old-generation heap, 32 MiB young-generation heap, 30-second timeout, and input/output/page/item/character/chunk limits are unchanged.

`RLIMIT_AS` limits the child's total virtual address space; it is not a resident-memory limit. Resident memory remains fail-closed under the independent `/proc/<pid>/status` watchdog.

## Evidence

- Native Ubuntu x64 CI with Node 22.22 rejected the normal 12-page release fixture at 1024 MiB with the generic non-zero child termination path. The explicit RSS, timeout, and stdout limit paths did not fire.
- A disposable linux/amd64 probe using the same V8 line, pdfjs-dist 5.4.296, real fixture, and page traversal observed approximately 1222 MiB peak virtual size and 194 MiB peak RSS. The probe used text-only DOM type stubs because the macOS workspace's optional native canvas binary was not portable into the disposable x64 container; native Ubuntu CI remains the authoritative acceptance proof.
- The configuration regression test now proves that `PDF_EXTRACTION_MAX_VIRTUAL_MEMORY_MB` cannot raise the 1536 MiB hard ceiling.

## Release acceptance

The change is accepted only when native Ubuntu x64 CI passes the real normal-fixture extraction, the configurable-ceiling regression, the RSS-bomb/timeout/crash cases, backend typecheck, and backend lint. If 1536 MiB still terminates on the native runner, the ceiling must not be raised again without recording the native child's peak `VmSize` and `VmRSS` and reviewing the physical-memory failure window.
