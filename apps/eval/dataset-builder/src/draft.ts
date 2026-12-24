import duplicateJudge from './gold/duplicate-judge/duplicate-judge.ts';
import duplicates from './gold/duplicates/duplicates.ts';
import search from './gold/search/search.ts';

for (const dataset of [search, duplicates, duplicateJudge]) {
  const { name, output } = dataset;
  try {
    const { splits, checks, funnel } = await dataset.build();
    for (const [subset, counts] of Object.entries(splits))
      for (const [split, queries] of Object.entries(counts))
        console.log(`${name} ${subset} ${split}: ${queries} queries`);
    for (const { name: check, severity, failing } of checks)
      console.log(`${name} ${check} (${severity}): ${failing} failing`);
    for (const [table, reasons] of Object.entries(funnel))
      for (const [reason, left] of Object.entries(reasons))
        console.log(`${name} ${table} ${reason}: ${left} left out`);
    console.log(`${name}: ${output}`);
  } catch (error) {
    console.error(
      `${name}: ${Error.isError(error) ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
