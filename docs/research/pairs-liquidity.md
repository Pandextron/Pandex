# Which coins can be trading pairs on TRON (checked 2026-12-02, mainnet, SunSwap)

Method: every SunSwap V3 pool ever created (596 pools, 465 tokens, from `PoolCreated` events), each token's
`symbol()` read on-chain, then the TRX/USDT side of each pool and of the V2 pairs vs WTRX and USDT measured.
A pair coin needs real depth: TRX buys of a paired token swap TRX into it, and graduation (~$9k at a $45k cap)
moves that much of it into the new pool.

| Coin | TRON address | Deepest pool (USD on the TRX/USDT side) | Usable as pair? |
|---|---|---|---|
| USDT | TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t | V3 0.05% vs TRX ~$45M | **Yes** (added) |
| HTX | TUPM7K8REVzD2UdV4R5fe5M8XbnR2DdoJ6 | V2 ~$31M | Yes |
| SUN | TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S | V2 ~$7.2M | Yes |
| JST | TCFLL5dx5ZJdKnWuesXxi1VPwjLVmWZZy9 | V2 ~$3.9M | Yes |
| USD1 | TPFqcBAaaUMCSVRCqPaQ9QnzKhmuoLR6Rc | V3 ~$21k vs TRX + ~$21k vs USDT | Not yet (too thin) |
| USDC | TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8 | V2 ~$9k | No (deprecated on TRON) |
| TUSD | TUpMhErZL2fhh4sVNULAbNKLokS4GjC1F4 | V2 ~$4k | No |
| USDD | TXDk8mbtRbXeYuMNS83CfKPaYYT8XWv9Hz | ~$0 | No |
| ETH (bridged) | THb4CqiFdwNHsWsQCs4JhzwjMWys4aqCbF | V2 ~$2k | No |
| WBTC | TYhWwKpw43ENFWBTGpzLHn3882f2au7SMi | V2 ~$700 | No |
| BTC (bridged) | TN3W4H6rK2ce4vX9YnFQHwKENnHjoxb3m9 | V2 ~$300 | No |
| DOGE (bridged) | THbVQp8kMjStKNnf2iCY6NEzThKMK5aBHg | ~$0 | No |
| XAUT | no TRON contract found (Tether lists none); no SunSwap pool | — | No (RWA "coming soon") |

Warning: 9 other contracts in SunSwap V3 pools call themselves "USDT". Only allowlisted addresses are ever offered.
Flap's wide list (BTC, ETH, DOGE, XAUT, stocks) comes from BNB Chain, where those assets have deep pools; TRON does not.
