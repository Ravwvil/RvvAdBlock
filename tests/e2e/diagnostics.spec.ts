import { traceFilters } from '../../scripts/lib/trace-filters.ts';
import { expect, test } from './helpers/extension.ts';

test('Chrome подтверждает объединённое правило для обоих хостов, но не соседнего', async ({
  extension,
  server,
}) => {
  const rulesetId = 'ublock';
  await expect.poll(() => extension.enabledRulesets()).toContain(rulesetId);
  const match = (host: string) =>
    extension.evaluate(
      async (request) =>
        (await chrome.declarativeNetRequest.testMatchOutcome(request)).matchedRules,
      {
        url: `${server.origin(host)}/probe.png`,
        initiator: server.origin('site.localhost'),
        type: 'image' as const,
      },
    );

  const [first] = await match('ublock.localhost');
  expect(first?.rulesetId).toBe(rulesetId);
  if (!first) throw new Error('В Chromium не сработало правило uBlock');
  expect(await match('rr-blocked.localhost')).toContainEqual(first);
  expect(await match('other.localhost')).not.toContainEqual(first);

  const entries = await traceFilters('e2e', { list: rulesetId, rule: first.ruleId });
  expect(entries.map((entry) => entry.text)).toEqual([
    '||ublock.localhost^',
    '||rr-blocked.localhost^',
  ]);
});
