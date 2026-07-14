# Landing font sources

The landing page self-hosts three OFL-1.1 fonts from the official
[`google/fonts`](https://github.com/google/fonts) repository. Only the generated
WOFF2 subsets in `public-src/fonts/` are published; this folder remains an
internal source/licensing record.

| Public family | Upstream source | Local subset | SHA-256 |
|---|---|---|---|
| Neryth Display / Bricolage Grotesque | `ofl/bricolagegrotesque/BricolageGrotesque[opsz,wdth,wght].ttf` | `neryth-display-latin-ext.woff2` | `571b8406662481ff3b882b2f7d89d57519e3ca3ba545975817d03b78fd593132` |
| Neryth Sans / Hanken Grotesk | `ofl/hankengrotesk/HankenGrotesk[wght].ttf` | `neryth-sans-latin-ext.woff2` | `80ea97664444433064d8cf887078467dcfe8b475697e2037fb1cd351c37e0af0` |
| Neryth Mono / JetBrains Mono | `ofl/jetbrainsmono/JetBrainsMono[wght].ttf` | `neryth-mono-latin-ext.woff2` | `d41eb887d6ea3cabcb5f213559fcf0672d8ded6308e53b91d0ba3c5d012fea93` |

Subsets cover Basic Latin, Latin-1, Latin Extended-A, the euro sign, directional
arrows, and the minus sign. Bricolage fixes optical size at 48 and width at 100
while retaining the 500–800 weight axis; JetBrains Mono is fixed at weight 600.
The three public files total 91,284 bytes. The unmodified upstream license for
each family is stored beside this record.
