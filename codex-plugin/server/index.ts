import { runCompanion } from '../../companion-core/server/runtime';
import { codex } from './host';
void runCompanion(codex).catch(() => {
  process.stderr.write('DuetSub startup failed\n');
  process.exitCode = 1;
});
