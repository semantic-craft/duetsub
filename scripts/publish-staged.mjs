import { execFileSync } from 'node:child_process';
import { lstatSync, renameSync } from 'node:fs';

// Node's rename cannot replace a nonempty directory or swap a link for a
// directory. Exchange both names in one syscall, leaving the old item in
// the caller's staging area for cleanup. Never unlink the live path first.
export function publishStaged(staged, target) {
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (!existing || (!existing.isDirectory() && !lstatSync(staged).isDirectory())) {
    renameSync(staged, target);
    return;
  }

  execFileSync('python3', ['-I', '-S', '-c', `
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
a, b = map(os.fsencode, sys.argv[1:])
if sys.platform == "darwin":
    result = libc.renamex_np(a, b, 2)  # RENAME_SWAP
elif sys.platform == "linux":
    result = libc.renameat2(-100, a, -100, b, 2)  # AT_FDCWD, RENAME_EXCHANGE
else:
    sys.exit("Atomic directory exchange requires macOS or Linux")
if result:
    err = ctypes.get_errno()
    raise OSError(err, os.strerror(err))
`, staged, target]);
}
