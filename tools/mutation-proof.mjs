import { isMainModule } from '../hooks/lib/io.mjs';
import { main } from './mutation-proof/run.mjs';

export * from './mutation-proof/run.mjs';

if (isMainModule(import.meta.url)) {
  main();
}
