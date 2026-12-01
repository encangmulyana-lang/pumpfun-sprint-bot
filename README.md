[![make.fun](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/encangmulyana-lang/pumpfun-sprint-bot/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/encangmulyana-lang/pumpfun-sprint-bot/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

# PumpRunner — Six-Hour Pump.fun Paper Trading Sprint

A hot-launch rider bot that paper-trades pump.fun memecoins on a 6-hour replay
for make.fun's Six-Hour Pump.fun Paper Trading Sprint.

## Idea

A coin's trade count in its first 100 slots after creation predicts its peak.
On the kit's dev data (1,222 coins): coins with 120+ early trades peaked on
average 2.0x their price at trade 60 (median 1.49x, 90% reached +8%); 60–119
averaged 1.39x; 20–59 averaged 1.33x; 0–19 averaged 0.88x. So the bot only
trades coins with 60+ early trades: 0.20 SOL on hot coins (120+ trades),
0.03 SOL on warm coins (60–119).

Peaks come fast (median 58 slots after trade 60 for hot coins) and the
collapse after the peak is brutal (median −69%), so exits trail the peak
tightly: once the price is +8% over the fill it sells on a 10% drop from the
peak; a −35% hard stop and 120-slot no-arm / 300-slot hold timeouts cut the
rest. The rare coins that reach 40 SOL of real reserve ride longer with a
30% trail and a 3,000-slot hold.

## Run it

The entrypoint is `main.ts` (Node 22, standard library only). It speaks the
agent-fun/replay/v2 protocol on stdin/stdout through the vendored shim
`vendor/makefun-bot.ts`. Grade it with the kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```
