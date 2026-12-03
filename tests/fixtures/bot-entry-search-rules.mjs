// A test stand-in for the bot entry (CLO_TEST_BOT_ENTRY, honoured in test mode only): the real bot, with the record of
// project rules for a search provider injected as recorded. This build keeps perplexity-search's record false, so a
// real process can only refuse it; this entry lets an e2e test show the send path that a recorded rule would open.
// Never used outside tests.
import { main } from '../../src/bot/main.mjs';

await main({ factories: { searchRulesRecorded: () => true } });
