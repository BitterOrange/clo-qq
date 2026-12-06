// A test stand-in for the bot entry (CLO_TEST_BOT_ENTRY, honoured in test mode only): the real bot, with the record of
// project rules for a search provider injected as not recorded. This build records the rules for every search provider
// (perplexity-search since 2026-12-05), so clo start's own entry can no longer show the search_rules refusal; this entry
// lets an e2e test show it in a real process, as a provider added later with its record false would behave.
// Never used outside tests.
import { main } from '../../src/bot/main.mjs';

await main({ factories: { searchRulesRecorded: () => false } });
