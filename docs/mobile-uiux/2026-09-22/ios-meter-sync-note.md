# iOS meter-input synchronization note

The offline Maestro flow now targets the meter field at 100% visibility and centered geometry, waits for its enabled state before tapping, then confirms the exact public synthetic reading is visible after paste before replacing the clipboard with the existing cleared marker. The post-keyboard-dismissal screenshot and exact `101` assertion remain the final checkpoint. Diagnostic output uses only finite categories, including the public cleared marker and bounded numeric non-fixture values; it never emits entered text or its length.

This improves synchronization but does not establish whether the previous failure was clipboard-consumption timing, focus, or geometry. Native simulator validation remains required.
