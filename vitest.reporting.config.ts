import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  test: { environment: 'node', include: [
    'src/test/meta-reporting.test.ts', 'src/test/composio-meta.test.ts', 'src/test/reporting-integrity.test.ts', 'src/test/performance-periods.test.ts',
    'src/test/sheet-metric-aggregation.test.ts', 'src/test/client-reporting.test.ts',
    'src/test/weekly-client-report.test.ts', 'src/test/reporting-scope.test.ts',
    'src/test/agency-reporting-math.test.ts', 'src/test/appointment-showed.test.ts',
    'src/test/spend-sheet-target.test.ts',
  ] },
});