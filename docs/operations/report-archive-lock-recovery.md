# Report archive lock recovery

The report archive store deliberately fails closed when an archive lock or reclaim marker is unreadable, live, or potentially abandoned. It does not automatically delete an abandoned `.reclaim` marker: checking a PID and then unlinking a shared marker is not an atomic compare-and-delete operation, so competing recovery processes could remove a newer process's marker.

## When this is needed

A save, read, or maintenance operation may return `REPORT_ARCHIVE_BUSY` with `recoveryRequired: true`. The message indicates that `.archive.lock.reclaim` exists and automatic recovery was intentionally refused.

## Safe operator procedure

1. Stop every running instance of HttpRunner Harness that may use this archive directory. On Windows, close all app windows and confirm the app process has exited in Task Manager. On macOS, quit the app and confirm it has exited in Activity Monitor.
2. Make a complete backup copy of the report archive directory before changing anything. Preserve the report files and the `.quarantine` directory.
3. Confirm no Harness process is running and no other machine or process is sharing this directory. Do not perform this procedure on a live shared/network directory.
4. In the archive directory, locate `.archive.lock` and `.archive.lock.reclaim`. Remove only these two coordination files if present. Do not delete report files, quarantine contents, or temporary report data as part of lock recovery.
5. Restart one Harness instance and verify that archive reads and writes work. If the busy error returns, stop and investigate filesystem permissions, shared-directory usage, and duplicate app processes rather than repeatedly deleting lock files.

If the directory is on a network filesystem, cloud-synced folder, or removable drive, do not assume local filesystem locking guarantees apply. Move the archive to a supported local filesystem or contact the application maintainer.

## Safety notes

- Never remove a lock or reclaim marker while any process may still be using the archive.
- Never infer ownership from a PID alone; process IDs can be reused.
- The recovery procedure changes only coordination metadata. The content-addressed report files remain untouched.
- This is an operator recovery procedure, not an end-user setup requirement.
