import { shareCodex } from './shared';
import { runCompanion } from '../../companion-core/server/runtime';
import { codex } from './host';
void runCompanion(codex, process.argv[2] === '--shared-codex' ? shareCodex : undefined).catch(
  () => {
    process.stderr.write('DuetSub startup failed\n');
    process.exitCode = 1;
  },
);
