import { runCompanion } from '../../companion-core/server/runtime';
import { antigravity } from './host';
void runCompanion(antigravity).catch(() => {
  process.stderr.write('DuetSub startup failed\n');
  process.exitCode = 1;
});
